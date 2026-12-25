"use strict";

const ENDPOINT = "wss://eventsub.wss.twitch.tv/ws";

// The owner authorizes every subscription on a single socket.
function subscriptions(id) {
	const channel = { broadcaster_user_id: id };
	return [
		["channel.channel_points_custom_reward_redemption.add", "1", channel],
		["channel.channel_points_custom_reward_redemption.update", "1", channel],
	];
}

// Use Twitch's handoff URL verbatim, never arbitrary destinations.
function trusted(value) {
	if (!URL.canParse(value)) return false;
	const url = new URL(value);
	return url.protocol === "wss:" && url.hostname.endsWith(".twitch.tv") &&
		!url.port && !url.username && !url.password;
}

// Retain delivery IDs across both reconnect paths.
function listen({ id, helix, signal, status, fail, notify }) {
	const seen = new Set();
	let active, handoff, retry, repair;
	let failures = 0;

	// Disconnect only owned sockets; ignore late close/error callbacks.
	function dispose(connection) {
		if (!connection) return;
		clearTimeout(connection.timer);
		connection.closed = true;
		try { connection.ws.close(); } catch {}
	}

	// Cancel both the current session and any in-flight transfer.
	function stop() {
		clearTimeout(retry);
		clearTimeout(repair);
		dispose(active);
		dispose(handoff);
		active = handoff = null;
	}
	signal.addEventListener("abort", stop, { once: true });

	// A lost connection (unlike session_reconnect) needs fresh subscriptions.
	function reconnect(minDelay = 0) {
		stop();
		if (signal.aborted) return;
		const delay = Math.max(minDelay, Math.min(60000, 1500 * 2 ** failures++));
		retry = setTimeout(() => connect(ENDPOINT), delay);
		status("connecting", "Переподключение к событиям Twitch…");
	}

	// Check the actual enabled subscription, not just HTTP 202.
	async function subscribe(connection, [type, version, condition]) {
		const transport = { method: "websocket", session_id: connection.id };
		const path = "eventsub/subscriptions";
		let result;
		try {
			result = await helix(path, {}, { type, version, condition, transport });
		} catch (error) {
			// A previous POST may have succeeded before its response was lost.
			if (error.status !== 409 || connection.group !== active?.group) throw error;
			result = await helix(path, { type });
		}
		const enabled = result.data?.some(sub =>
			sub.status === "enabled" && sub.type === type && sub.version === version &&
			sub.transport?.method === "websocket" && sub.transport.session_id === connection.id &&
			Object.entries(condition).every(([key, value]) => sub.condition?.[key] === value));
		if (!enabled)
			throw Error("Twitch не подтвердил подписку.");
	}

	// Register both topics, repairing only those that Twitch did not confirm.
	async function register(connection, pending) {
		const results = await Promise.allSettled(pending.map(sub => subscribe(connection, sub)));
		if (connection.group !== active?.group) return;
		const missing = pending.filter((_, i) => results[i].status === "rejected");
		if (missing.length === pending.length && pending.length === 2) return reconnect(15000);
		failures = 0;
		if (missing.length) {
			repair = setTimeout(() => register(active, missing), 60000);
			status("connected", "Часть событий Twitch недоступна (" + missing.length + "). Повторяем подключение.", { partial:true });
		} else {
			status("connected", "Twitch подключён");
		}
	}

	// A new welcome completes the transfer, preserving existing subscriptions.
	function welcome(connection, session) {
		if (connection.id || !session?.id || session.status !== "connected") return;
		connection.id = session.id;
		connection.timeout = (Number(session.keepalive_timeout_seconds) || 10) * 1000 + 2000;
		if (connection === handoff) {
			dispose(active);
			handoff = null;
			active = connection;
		} else {
			register(connection, subscriptions(id));
		}
	}

	// Keep the session delivery ID separate from the redemption ID.
	function deliver(metadata, payload) {
		const key = metadata.message_id;
		const type = metadata.subscription_type;
		if (!key || !type || !payload?.event || seen.has(key)) return;
		seen.add(key);
		if (seen.size > 8192) seen.delete(seen.values().next().value);
		notify({ type, event: payload.event, id: key, at: metadata.message_timestamp });
	}

	// Native WebSocket handles ping/pong. Only data frames reset the watchdog.
	function connect(url, previous) {
		if (signal.aborted) return;
		let ws;
		try { ws = new WebSocket(url); } catch { return reconnect(); }
		const connection = { ws, group: previous?.group || Symbol() };
		if (previous) handoff = connection;
		else active = connection;
		const lost = () => {
			if (!connection.closed) reconnect();
		};
		connection.timer = setTimeout(lost, 15000);
		ws.onclose = ws.onerror = lost;
		ws.onmessage = ({ data }) => {
			if (connection.closed) return;
			let frame;
			try { frame = JSON.parse(data); } catch { return; }
			const { metadata, payload } = frame || {};
			const kind = metadata?.message_type;
			if (kind === "session_welcome") welcome(connection, payload?.session);
			if (!connection.id) return;
			if (["session_welcome", "session_keepalive", "notification"].includes(kind)) {
				clearTimeout(connection.timer);
				connection.timer = setTimeout(lost, connection.timeout);
			}
			if (kind === "notification") deliver(metadata, payload);
			if (kind === "session_reconnect" && !handoff) {
				const target = payload?.session?.reconnect_url;
				if (trusted(target)) connect(target, connection);
				else reconnect();
			}
			if (kind === "revocation") {
				const reason = payload?.subscription?.status;
				if (reason === "authorization_revoked" || reason === "user_removed")
					fail("Доступ Twitch отозван. Войдите снова.");
				else reconnect(30000);
			}
		};
	}

	connect(ENDPOINT);
}

module.exports = { listen };
