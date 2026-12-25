"use strict";

const timers = require("node:timers/promises");
const OAUTH = "https://id.twitch.tv/oauth2/";
const SCOPES = ["channel:manage:redemptions"];

// Only local messages may cross IPC.
class LoginError extends Error {}

// Bound the whole exchange, including the response body.
async function request(url, signal, options = {}) {
	signal.throwIfAborted();
	const response = await fetch(url, {
		...options, redirect: "error",
		signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
	});
	if (response.status === 204) return {};
	const body = await response.json().catch(() => null);
	signal.throwIfAborted();
	if (!response.ok) {
		const reason = body?.message || body?.error || "";
		throw Object.assign(Error("Ошибка Twitch: " + response.status), { status: response.status, reason });
	}
	if (!body || typeof body !== "object") throw Error("Нет ответа Twitch");
	return body;
}

// Twitch public clients use form encoding and no secret.
function grant(path, clientId, params, signal) {
	return request(OAUTH + path, signal, {
		method: "POST",
		body: new URLSearchParams({ client_id: clientId, ...params }),
	});
}

// The activation code is public; device_code never leaves the main process.
async function authorize({ clientId, open, signal, status }) {
	const scopes = SCOPES.join(" ");
	const info = await grant("device", clientId, { scopes }, signal);
	const url = new URL(info.verification_uri);
	if (url.origin !== "https://www.twitch.tv" || url.pathname !== "/activate" ||
		url.username || url.password || !info.device_code || !info.user_code || !(info.expires_in > 0))
		throw new LoginError("Twitch вернул неверные данные для входа.");
	const expires = Date.now() + info.expires_in * 1000;
	let interval = Math.max(1000, Number(info.interval) * 1000 || 5000);
	const activation = { url: url.href, code: info.user_code };
	status("auth", "Подтвердите вход на Twitch.", activation);
	try {
		await open(url.href);
	} catch {
		status("auth", "Откройте ссылку Twitch и введите код.", activation);
	}
	while (Date.now() < expires) {
		await timers.setTimeout(Math.min(interval, expires - Date.now()), undefined, { signal });
		if (Date.now() >= expires) break;
		try {
			return await grant("token", clientId, {
				device_code: info.device_code, scopes,
				grant_type: "urn:ietf:params:oauth:grant-type:device_code",
			}, signal);
		} catch (error) {
			signal.throwIfAborted();
			if (error.reason === "authorization_pending") continue;
			if (error.reason === "slow_down" || error.status === 429) interval += 5000;
			else if (!error.status || error.status >= 500) interval = Math.min(interval * 2, 30000);
			else if (/denied|declined/i.test(error.reason)) throw new LoginError("Вход в Twitch отменён.");
			else break;
		}
	}
	throw new LoginError("Код Twitch недействителен. Повторите вход.");
}

// One credential generation per start/login, shared by all requests.
function createApi({ clientId, save, signal, fail }, saved) {
	let token = saved;
	let checking;
	let verified = false;
	const reenter = "Нужно заново войти в Twitch.";

	// Save a rotated refresh token before any further network request.
	function persist(value) {
		signal.throwIfAborted();
		try {
			save(value);
			token = value;
		} catch {
			throw new LoginError("Не удалось сохранить вход в защищённом хранилище.");
		}
	}

	// Keep only credentials and the identity they belong to.
	function accept(pair) {
		if (!pair.access_token || !pair.refresh_token) throw new LoginError(reenter);
		verified = false;
		persist({ clientId, userId: token?.userId, accessToken: pair.access_token, refreshToken: pair.refresh_token });
	}

	// Validate the client, owner and scopes, including after rotation.
	async function inspect() {
		const user = await request(OAUTH + "validate", signal, {
			headers: { Authorization: "OAuth " + token.accessToken },
		});
		if (user.client_id !== clientId || !user.user_id || !user.login ||
			(token.userId && user.user_id !== token.userId) ||
			!Array.isArray(user.scopes) || SCOPES.some(scope => !user.scopes.includes(scope)))
			throw new LoginError("Аккаунт или права Twitch изменились. Войдите снова.");
		if (!token.userId) persist({ ...token, userId: user.user_id });
		verified = true;
		return user;
	}

	// Retry only a rejected credential, never a network failure.
	async function check(rotate) {
		if (token?.clientId !== clientId || !token.accessToken) throw new LoginError(reenter);
		if (!rotate) {
			try {
				return await inspect();
			} catch (error) {
				if (error.status !== 401) throw error;
			}
		}
		verified = false;
		if (!token.refreshToken) throw new LoginError(reenter);
		try {
			accept(await grant("token", clientId, {
				grant_type: "refresh_token", refresh_token: token.refreshToken,
			}, signal));
			return await inspect();
		} catch (error) {
			if ([400, 401, 403].includes(error.status)) throw new LoginError(reenter);
			throw error;
		}
	}

	// Public Device Flow refresh tokens are single-use.
	function validate(rotate = false) {
		checking ??= check(rotate).catch(error => {
			if (error instanceof LoginError) fail(error.message);
			throw error;
		}).finally(() => { checking = null; });
		return checking;
	}

	// Never retry a send on ambiguous delivery (disconnect, 5xx, timeout).
	async function helix(path, params = {}, body, method = body ? "POST" : "GET") {
		const query = new URLSearchParams(params);
		const url = "https://api.twitch.tv/helix/" + path + (query.size ? "?" + query : "");
		if (!verified || checking) await validate();
		for (let attempt = 0; ; attempt++) {
			const current = token;
			const headers = { "Client-Id": clientId, Authorization: "Bearer " + current.accessToken };
			const options = { headers, method };
			if (body) {
				headers["Content-Type"] = "application/json";
				options.body = JSON.stringify(body);
			}
			try {
				return await request(url, signal, options);
			} catch (error) {
				if (error.status !== 401 || attempt) throw error;
				if (checking) await checking;
				if (token === current) await validate(true);
				else if (!verified) await validate();
			}
		}
	}

	return { accept, validate, helix };
}

module.exports = { authorize, createApi, LoginError };
