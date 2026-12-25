"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { authorize, createApi, LoginError } = require("../core/twitch-auth.cjs");
const { listen } = require("../core/twitch-eventsub.cjs");

const clientId = "test-client";
const owner = { client_id: clientId, user_id: "42", login: "owner", scopes: ["channel:manage:redemptions"] };
const saved = { clientId, userId: "42", accessToken: "access-old", refreshToken: "refresh+/%old" };
const pair = { access_token: "access-new", refresh_token: "refresh-new" };
const rotated = { clientId, userId: "42", accessToken: pair.access_token, refreshToken: pair.refresh_token };
const rewards = "channel_points/custom_rewards";
const add = "channel.channel_points_custom_reward_redemption.add";
const update = "channel.channel_points_custom_reward_redemption.update";
const at = "2026-12-24T10:20:30Z";
const flush = () => new Promise(resolve => setImmediate(resolve));
const json = (data, status = 200) => Response.json(data, { status });

// Keep credentials in memory and intercept only the HTTP boundary.
function setup(t, respond, initial = saved) {
	const controller = new AbortController();
	const { signal } = controller;
	const calls = [], writes = [], failures = [];
	const fail = message => failures.push(message);
	const api = createApi({ clientId, signal, fail, save: value => writes.push(value) }, initial);
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse(at) });
	t.after(() => controller.abort());
	t.mock.method(globalThis, "fetch", async (target, options) => {
		const request = new Request(target, options);
		const url = new URL(request.url);
		const path = url.pathname.slice(1);
		const oauth = path.startsWith("oauth2/");
		assert.equal(url.origin, oauth ? "https://id.twitch.tv" : "https://api.twitch.tv");
		const body = request.body && (oauth ? new URLSearchParams(await request.text()) : await request.json());
		const call = { path, method: request.method, headers: request.headers, query: url.searchParams, body };
		calls.push(call);
		const response = await respond(call);
		if (response) return response;
		if (path === "oauth2/validate") return json(owner);
		assert.fail("Unexpected Twitch request: " + request.url);
	});
	const tick = async ms => {
		t.mock.timers.tick(ms);
		await flush();
	};
	return { controller, signal, api, fail, failures, calls, writes, tick };
}

test("Public Device Flow requests only reward management and waits for approval", async t => {
	const activation = "https://www.twitch.tv/activate?device-code=PUBLIC";
	const device = {
		device_code: "private-device", user_code: "PUBLIC", verification_uri: activation, interval: 5, expires_in: 120,
	};
	const opened = [], statuses = [];
	const pending = ["authorization_pending", "slow_down"];
	const s = setup(t, ({ path }) => {
		if (path === "oauth2/device") return json(device);
		if (path === "oauth2/token") return pending.length ? json({ message: pending.shift() }, 400) : json(pair);
	}, null);
	const login = authorize({
		clientId, signal: s.signal, open: url => opened.push(url),
		status: (state, message, info) => statuses.push({ state, message, info }),
	});
	await flush();
	assert.deepEqual(opened, [activation]);
	assert.equal(statuses[0].state, "auth");
	assert.deepEqual(statuses[0].info, { url: activation, code: "PUBLIC" });
	await s.tick(5000);
	await s.tick(5000);
	await s.tick(9999);
	assert.equal(s.calls.length, 3);
	await s.tick(1);
	s.api.accept(await login);
	assert.deepEqual(await s.api.validate(), owner);
	assert.deepEqual(s.writes.at(-1), rotated);
	assert.deepEqual(s.calls.map(call => call.path), [
		"oauth2/device", "oauth2/token", "oauth2/token", "oauth2/token", "oauth2/validate",
	]);
	for (const { method, path, body } of s.calls.slice(0, -1)) {
		assert.equal(method, "POST");
		assert.equal(body.get("client_id"), clientId);
		assert.equal(body.has("client_secret"), false);
		assert.deepEqual(body.getAll("scopes"), owner.scopes);
		if (path === "oauth2/token") {
			assert.equal(body.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
			assert.equal(body.get("device_code"), device.device_code);
		}
	}
	assert.equal(s.calls.at(-1).headers.get("Authorization"), "OAuth access-new");
	assert.doesNotMatch(JSON.stringify(statuses), /private-device|access-new|refresh-new/);
});

test("Helix defaults to GET or POST and preserves numeric and disabled values", async t => {
	const result = { data: [{ id: "reward", cost: 120 }] };
	const s = setup(t, ({ path }) => {
		if (path === "helix/" + rewards) return json(result);
	});
	const params = { broadcaster_id: owner.user_id };
	const body = { title: "Ornament", cost: 120, is_max_per_stream_enabled: true, max_per_stream: 3 };
	assert.deepEqual(await s.api.helix(rewards, { ...params, first: 0, only_manageable_rewards: false }), result);
	assert.deepEqual(await s.api.helix(rewards, params, body), result);
	const [, get, post] = s.calls;
	assert.equal(get.method, "GET");
	assert.equal(get.body, null);
	assert.deepEqual(Object.fromEntries(get.query), { ...params, first: "0", only_manageable_rewards: "false" });
	assert.equal(post.method, "POST");
	assert.equal(post.headers.get("Content-Type"), "application/json");
	assert.deepEqual(post.body, body);
});

test("Parallel 401s rotate once, revalidate and replay PATCH and DELETE unchanged on 204", async t => {
	const s = setup(t, ({ path, headers }) => {
		if (path === "oauth2/token") return json(pair);
		if (path === "oauth2/validate" && headers.get("Authorization") === "OAuth access-new")
			assert.deepEqual(s.writes, [rotated]);
		if (path === "helix/" + rewards) {
			if (headers.get("Authorization") === "Bearer access-old") return json({}, 401);
			return new Response(null, { status: 204 });
		}
	});
	const params = { broadcaster_id: owner.user_id, id: "reward" };
	const changes = { cost: 250, is_enabled: false, is_max_per_stream_enabled: false, max_per_stream: 0 };
	const results = await Promise.all([
		s.api.helix(rewards, params, changes, "PATCH"),
		s.api.helix(rewards, { ...params, id: "obsolete" }, undefined, "DELETE"),
	]);
	assert.deepEqual(results, [{}, {}]);
	assert.deepEqual(s.failures, []);
	const refresh = s.calls.filter(call => call.path === "oauth2/token");
	assert.equal(refresh.length, 1);
	assert.equal(refresh[0].method, "POST");
	assert.deepEqual(Object.fromEntries(refresh[0].body), {
		client_id: clientId, grant_type: "refresh_token", refresh_token: saved.refreshToken,
	});
	const checks = s.calls.filter(call => call.path === "oauth2/validate");
	assert.deepEqual(checks.map(call => call.headers.get("Authorization")), ["OAuth access-old", "OAuth access-new"]);
	for (const method of ["PATCH", "DELETE"]) {
		const attempts = s.calls.filter(call => call.method === method);
		assert.deepEqual(attempts.map(call => call.headers.get("Authorization")), ["Bearer access-old", "Bearer access-new"]);
		for (const { headers, query, body } of attempts) {
			assert.equal(headers.get("Client-Id"), clientId);
			assert.deepEqual(Object.fromEntries(query), method === "PATCH" ? params : { ...params, id: "obsolete" });
			assert.deepEqual(body, method === "PATCH" ? changes : null);
		}
	}
});

test("A refreshed token with read-only access cannot send a reward request", async t => {
	const s = setup(t, ({ path, headers }) => {
		if (path === "oauth2/token") return json(pair);
		if (path === "oauth2/validate") {
			if (headers.get("Authorization") === "OAuth access-old") return json({}, 401);
			return json({ ...owner, scopes: ["channel:read:redemptions"] });
		}
	});
	await assert.rejects(s.api.helix(rewards), LoginError);
	assert.equal(s.failures.length, 1);
	assert.deepEqual(s.calls.map(call => call.path), ["oauth2/validate", "oauth2/token", "oauth2/validate"]);
});

// Pass raw frames to listen() and send subscriptions through the real Helix client.
function eventSub(t, intercept, notify) {
	const sockets = [], events = [], states = [], subscriptions = [];
	const s = setup(t, call => {
		if (call.path !== "helix/eventsub/subscriptions") return;
		subscriptions.push(call.body);
		return intercept?.(call.body) ?? json({ data: [{ ...call.body, status: "enabled" }] }, 202);
	});
	const original = globalThis.WebSocket;
	t.after(() => { globalThis.WebSocket = original; });
	globalThis.WebSocket = class {
		constructor(url) {
			this.url = url;
			this.closed = false;
			sockets.push(this);
		}
		close() {
			this.closed = true;
			this.onclose?.();
		}
		frame(kind, payload, metadata) {
			this.onmessage({ data: JSON.stringify({ metadata: { message_type: kind, ...metadata }, payload }) });
		}
		welcome(id, timeout = 10) {
			this.frame("session_welcome", { session: { id, status: "connected", keepalive_timeout_seconds: timeout } });
		}
		notify(key, type, event, timestamp = at) {
			this.frame("notification", { event }, {
				message_id: key, subscription_type: type, subscription_version: "1", message_timestamp: timestamp,
			});
		}
	};
	listen({
		id: owner.user_id, helix: s.api.helix, signal: s.signal, fail: s.fail,
		status: (state, message, info) => states.push({ state, ...info }),
		notify: notify ?? (message => events.push(message)),
	});
	return { ...s, sockets, events, states, subscriptions };
}

// Compare both topics and the exact owner and socket, independent of POST order.
function checkSubscriptions(s, sessionId) {
	const calls = s.calls.filter(call => call.path === "helix/eventsub/subscriptions" &&
		call.body?.transport.session_id === sessionId);
	assert.equal(calls.length, 2);
	for (const type of [add, update]) {
		const call = calls.find(item => item.body.type === type);
		assert.equal(call.method, "POST");
		assert.equal(call.headers.get("Authorization"), "Bearer access-old");
		assert.deepEqual(call.body, {
			type, version: "1", condition: { broadcaster_user_id: owner.user_id },
			transport: { method: "websocket", session_id: sessionId },
		});
	}
}

test("EventSub delivers a purchase and its cancellation once across handoff and reconnect", async t => {
	const s = eventSub(t);
	const first = s.sockets[0];
	assert.equal(first.url, "wss://eventsub.wss.twitch.tv/ws");
	first.welcome("alpha");
	await flush();
	assert.deepEqual(s.states.at(-1), { state: "connected" });
	checkSubscriptions(s, "alpha");
	const purchase = {
		id: "redemption", broadcaster_user_id: owner.user_id, user_id: "72", user_login: "viewer",
		status: "unfulfilled", user_input: "A & B + 50%", reward: { id: "reward", title: "Ornament", cost: 250 },
	};
	const canceled = { ...purchase, status: "canceled" };
	const canceledAt = "2026-12-24T10:21:05Z";
	const url = "wss://eventsub.wss.twitch.tv/ws?reconnect=a%2Bb";
	first.frame("session_reconnect", { session: { reconnect_url: url } });
	const second = s.sockets[1];
	assert.equal(second.url, url);
	assert.equal(first.closed, false);
	first.notify("purchase", add, purchase);
	first.notify("purchase", add, purchase);
	second.welcome("beta");
	assert.equal(first.closed, true);
	first.notify("late", add, purchase);
	second.notify("purchase", add, purchase);
	second.notify("cancel", update, canceled, canceledAt);
	second.notify("cancel", update, canceled, canceledAt);
	await flush();
	assert.equal(s.subscriptions.length, 2);
	assert.deepEqual(s.events, [
		{ type: add, event: purchase, id: "purchase", at },
		{ type: update, event: canceled, id: "cancel", at: canceledAt },
	]);

	await s.tick(9000);
	second.frame("session_keepalive", {});
	await s.tick(9000);
	assert.equal(second.closed, false);
	await s.tick(3001);
	assert.equal(second.closed, true);
	assert.equal(s.states.at(-1).state, "connecting");
	await s.tick(1500);
	const third = s.sockets[2];
	assert.equal(third.url, first.url);
	third.welcome("gamma");
	await flush();
	assert.equal(s.subscriptions.length, 4);
	checkSubscriptions(s, "gamma");
	assert.deepEqual(s.states.at(-1), { state: "connected" });
	third.notify("purchase", add, purchase);
	third.notify("cancel", update, canceled, canceledAt);
	const next = { ...purchase, id: "another-redemption" };
	third.notify("next", add, next);
	assert.equal(s.events.length, 3);
	assert.deepEqual(s.events.at(-1), { type: add, event: next, id: "next", at });
	s.controller.abort();
	assert.equal(third.closed, true);
	third.notify("after-stop", add, next);
	await s.tick(60000);
	assert.equal(s.events.length, 3);
	assert.equal(s.sockets.length, 3);
	assert.deepEqual(s.failures, []);
});

test("EventSub repairs only the cancellation subscription confirmed for a different socket", async t => {
	let wrongSocket = true;
	const s = eventSub(t, body => {
		if (body.type !== update || !wrongSocket) return;
		wrongSocket = false;
		const transport = { method: "websocket", session_id: "other" };
		return json({ data: [{ ...body, status: "enabled", transport }] }, 202);
	});
	s.sockets[0].welcome("alpha", 120);
	await flush();
	assert.equal(s.states.at(-1).partial, true);
	await s.tick(60000);
	assert.equal(s.sockets.length, 1);
	assert.equal(s.subscriptions.length, 3);
	assert.equal(s.subscriptions.at(-1).type, update);
	assert.equal(s.subscriptions.at(-1).transport.session_id, "alpha");
	assert.deepEqual(s.states.at(-1), { state: "connected" });
});

test("EventSub retains the last 8192 delivery IDs and evicts only the oldest", async t => {
	let delivered = 0;
	const s = eventSub(t, null, () => { delivered++; });
	const socket = s.sockets[0];
	socket.welcome("alpha");
	await flush();
	const event = { id: "redemption" };
	for (let i = 0; i < 8192; i++) socket.notify(String(i), add, event);
	socket.notify("0", add, event);
	assert.equal(delivered, 8192);
	socket.notify("8192", add, event);
	socket.notify("1", add, event);
	socket.notify("8192", add, event);
	assert.equal(delivered, 8193);
	socket.notify("0", add, event);
	assert.equal(delivered, 8194);
});
