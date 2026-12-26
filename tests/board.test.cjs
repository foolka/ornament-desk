"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempDisposableSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { Board, limit, defaults, settings, place, portrait } = require("../core/board.cjs");
const { Reward, fields, preset, remote } = require("../core/reward.cjs");

const channel = "42";
const other = "73";
const endpoint = "channel_points/custom_rewards";
const requests = endpoint + "/redemptions";
const flush = () => new Promise(resolve => setImmediate(resolve));

// Only restart tests need an on-disk SQLite database.
function database(t, persistent = false) {
	const dir = persistent ? mkdtempDisposableSync(join(tmpdir(), "ornament-test-")) : null;
	const file = dir ? join(dir.path, "board.sqlite") : ":memory:";
	let board = new Board(file);
	t.after(() => {
		board.close();
		dir?.remove();
	});
	return {
		board,
		restart() {
			board.close();
			board = new Board(file);
			return board;
		},
	};
}

// Use the same redemption ID for EventSub and Helix status updates.
function redemption(id, changes = {}) {
	return {
		id, broadcaster_user_id: channel, reward: { id: "ornament", cost: 500 },
		user_id: "101", user_name: "Viewer", user_login: "viewer", status: "unfulfilled", ...changes,
	};
}

// Twitch returns nested settings, not the flat POST/PATCH body.
function managed(changes = {}) {
	return {
		id: "ornament", broadcaster_id: channel, title: "Ornament", prompt: "Hang it", cost: 500,
		background_color: "#C32244", is_enabled: true, is_paused: false, ...changes,
	};
}

// Record the Helix boundary; avatar lookups are empty unless explicitly supplied.
function service(board, respond, { users = [], ...options } = {}) {
	const calls = [], lookups = [];
	let changes = 0;
	const reward = new Reward({
		board, channel, active: () => true, changed: () => { changes++; },
		fetchImage: async () => null, ...options,
		async api(path, params, body, method = "GET") {
			if (path === "users") {
				lookups.push(params);
				return { data: users };
			}
			const call = { path, params, body, method };
			calls.push(call);
			assert.ok(respond, "Unexpected Helix request: " + path);
			return respond(call);
		},
	});
	return { reward, calls, lookups, changes: () => changes };
}

test("Branch settings enforce size and drop bounds without accepting image paths", () => {
	const current = { ...defaults, branchUrl: "local-branch", bowUrl: "local-bow" };
	for (const values of [{ size: 50, drop: 70, bow: false }, { size: 200, drop: 175, bow: true }]) {
		const input = { ...values, branchUrl: "other", bowUrl: "other" };
		assert.deepEqual(settings(input, current), { ...current, ...values });
	}
	const previous = { ...current, branchHeight: 79 };
	assert.equal(settings({ size:100, drop:100, bow:true }, previous).branchHeight, 79);
	for (const branchHeight of [20, 120])
		assert.equal(settings({ ...defaults, branchHeight }, current).branchHeight, branchHeight);
	for (const invalid of [{ branchHeight:19 }, { branchHeight:121 }, { branchHeight:40.5 }, { branchHeight:"70" },
		{ size: 49 }, { size: 201 }, { drop: 69 }, { drop: 176 }, { drop: 100.5 }, { bow: 1 }])
		assert.throws(() => settings({ ...defaults, ...invalid }), /invalid/);
});

test("Placement fills gaps; the 21st ball replaces only the oldest without losing its receipt", t => {
	const { board } = database(t);
	assert.equal(limit, 20);
	const gap = place([{ slot: 0 }, { slot: 19 }], () => 0);
	assert.ok(gap.slot >= 7 && gap.slot <= 12);
	for (let i = 0; i < limit; i++) assert.equal(board.receive(channel, redemption(String(i))), true);
	const full = board.rows(channel);
	assert.equal(new Set(full.map(row => row.slot)).size, limit);
	for (const row of full) {
		assert.ok(row.slot >= 0 && row.slot < limit);
		assert.ok(row.size >= 68 && row.size <= 81);
		assert.ok(row.dropPx >= 84 && row.dropPx <= 123);
		const next = full.find(item => item.slot === row.slot + 1);
		if (next) assert.notEqual(row.hue, next.hue);
	}
	assert.equal(board.receive(channel, redemption("extra")), true);
	const after = board.rows(channel);
	assert.deepEqual(after.slice(0, -1), full.slice(1));
	assert.equal(after.at(-1).slot, full[0].slot);
	assert.equal(after.at(-1).redemption, "extra");
	assert.equal(board.receive(channel, redemption("0")), false);
	assert.deepEqual(board.rows(channel), after);
	assert.equal(board.pending(channel, "ornament").length, 21);
});

test("A failed SQLite insertion rolls back both the eviction and the new receipt", t => {
	const { board } = database(t);
	for (let i = 0; i < limit; i++) board.receive(channel, redemption(String(i)));
	const full = board.rows(channel);
	board.db.exec(`
		CREATE TEMP TRIGGER fail_insert BEFORE INSERT ON balls
		BEGIN
			SELECT RAISE(ABORT, 'test write error');
		END;
	`);
	assert.throws(() => board.receive(channel, redemption("retry")), /test write error/);
	assert.deepEqual(board.rows(channel), full);
	assert.equal(board.pending(channel, "ornament").includes("retry"), false);
	board.db.exec("DROP TRIGGER temp.fail_insert");
	assert.equal(board.receive(channel, redemption("retry")), true);
	assert.equal(board.rows(channel).at(-1).redemption, "retry");
});

test("SQLite restart keeps the branch, source key, reward and receipts after removal or cancellation", t => {
	const { board, restart } = database(t, true);
	const { reward } = service(board);
	reward.set(remote(managed()));
	const key = board.get("key");
	assert.ok(key);
	board.receive(channel, redemption("removed"));
	board.receive(channel, redemption("kept"));
	board.receive(channel, redemption("canceled", { status: "canceled" }));
	board.remove(channel, board.rows(channel)[0].seq);
	assert.equal(board.attach(channel, "101", "avatar"), 1);
	const before = board.rows(channel);
	const reopened = restart();
	assert.equal(reopened.get("key"), key);
	assert.deepEqual(service(reopened).reward.value, remote(managed()));
	assert.deepEqual(reopened.rows(channel), before);
	assert.deepEqual(reopened.pending(channel, "ornament").sort(), ["kept", "removed"]);
	for (const id of ["removed", "kept", "canceled"]) assert.equal(reopened.receive(channel, redemption(id)), false);
	assert.deepEqual(reopened.rows(channel), before);
	reopened.remove(channel, "all");
	const cleared = restart();
	assert.equal(cleared.receive(channel, redemption("kept")), false);
	assert.deepEqual(cleared.rows(channel), []);
});

test("Channel, reward and viewer boundaries apply even with identical redemption IDs", t => {
	const { board } = database(t);
	const a = service(board).reward;
	const b = service(board, null, { channel: other }).reward;
	a.set(remote(managed()));
	b.set(remote(managed({ id: "other", broadcaster_id: other })));
	const first = redemption("shared");
	const second = redemption("shared", { broadcaster_user_id: other, reward: { id: "other" } });
	a.receive(second);
	b.receive(first);
	a.receive({ ...first, reward: second.reward });
	b.receive({ ...first, reward: second.reward });
	assert.deepEqual(board.rows(channel), []);
	assert.deepEqual(board.rows(other), []);
	a.receive(first);
	board.attach(channel, first.user_id, "image");
	b.receive(second);
	assert.equal(board.rows(other)[0].avatar, null);
	assert.deepEqual(board.pending(channel, "other"), []);
	assert.deepEqual(board.pending(other, "ornament"), []);
	board.remove(channel, board.rows(other)[0].seq);
	assert.equal(board.rows(other).length, 1);
	assert.equal(board.rows(channel).length, 1);
	a.receive({ ...first, status: "CANCELED" });
	assert.deepEqual(board.rows(channel), []);
	assert.deepEqual(board.pending(channel, "ornament"), []);
	assert.deepEqual(board.pending(other, "other"), ["shared"]);
	board.remove(channel, "all");
	assert.equal(board.rows(other).length, 1);
	assert.equal(service(board).reward.id(), "ornament");
	assert.equal(service(board, null, { channel: other }).reward.id(), "other");
});

test("Malformed events leave no receipt; cancellation before add and duplicate updates are final", t => {
	const { board } = database(t);
	for (const invalid of [{ id: "" }, { id: 1 }, { user_id: "" }, { reward: {} },
		{ broadcaster_user_id: other }, { status: "unknown" }])
		assert.equal(board.receive(channel, redemption("one", invalid)), false);
	assert.deepEqual(board.pending(channel, "ornament"), []);
	assert.equal(board.receive(channel, redemption("one")), true);
	assert.equal(board.receive(channel, redemption("one", { status: "fulfilled" })), false);
	assert.equal(board.receive(channel, redemption("one")), false);
	assert.deepEqual(board.pending(channel, "ornament"), []);
	assert.equal(board.rows(channel).length, 1);
	const canceled = redemption("late", { status: "canceled", user_id: null });
	assert.equal(board.receive(channel, canceled), false);
	assert.equal(board.receive(channel, redemption("late", { status: "fulfilled" })), false);
	assert.equal(board.receive(channel, redemption("one", { status: "canceled" })), true);
	assert.equal(board.receive(channel, redemption("one", { status: "canceled" })), false);
	assert.deepEqual(board.rows(channel), []);
});

test("Reward drafts enforce integer prices, limits, text lengths and color", () => {
	const draft = preset("en");
	assert.equal(draft.cost, 500);
	assert.deepEqual(preset("unknown"), preset("ru"));
	for (const lang of ["ru", "uk", "en"]) assert.doesNotThrow(() => fields(preset(lang), true));
	const max = { cost: 1e9, perStream: 1e6, perUser: 1e6, cooldown: 604800 };
	const body = fields({ ...draft, ...max, title: "x".repeat(45), prompt: "y".repeat(200) }, false);
	assert.equal(body.cost, 1e9);
	assert.equal(body.max_per_stream, 1e6);
	assert.equal(body.max_per_user_per_stream, 1e6);
	assert.equal(body.global_cooldown_seconds, 604800);
	for (const [key, ceiling] of Object.entries(max)) {
		for (const value of [-1, 1.5, "1", NaN, ceiling + 1])
			assert.throws(() => fields({ ...draft, [key]: value }, true), /invalid/, key + ": " + value);
	}
	for (const invalid of [{ cost: 0 }, { title: "  " }, { title: "x".repeat(46) },
		{ prompt: "x".repeat(201) }, { color: "#abc" }])
		assert.throws(() => fields({ ...draft, ...invalid }, false), /invalid/);
});

test("POST and PATCH send exact prices, preserve limits and omit disabled numbers", async t => {
	const { board } = database(t);
	const row = managed({
		cost: 1, max_per_user_per_stream_setting: { is_enabled: true, max_per_user_per_stream: 3 },
		max_per_stream_setting: { is_enabled: false, max_per_stream: 9 },
	});
	const updated = {
		...row, cost: 750, is_enabled: false, is_paused: true,
		max_per_stream_setting: { is_enabled: true, max_per_stream: 25 },
		max_per_user_per_stream_setting: { is_enabled: false, max_per_user_per_stream: 3 },
		global_cooldown_setting: { is_enabled: true, global_cooldown_seconds: 90 },
	};
	const { reward, calls } = service(board, ({ method }) => {
		if (method === "GET") return { data: [] };
		return { data: [method === "POST" ? row : updated] };
	});
	const draft = { ...preset("en"), title: " Ornament ", prompt: " Hang it ", cost: 1, perUser: 3 };
	await assert.rejects(reward.publish(draft), /wait/);
	await reward.refresh();
	assert.deepEqual(calls, [{
		path: endpoint, params: { broadcaster_id: channel, only_manageable_rewards: "true" }, method: "GET", body: undefined,
	}]);
	await reward.publish(draft);
	const common = {
		title: "Ornament", prompt: "Hang it", background_color: "#C32244",
		is_user_input_required: false, should_redemptions_skip_request_queue: false,
	};
	assert.deepEqual(calls[1], {
		path: endpoint, method: "POST", params: { broadcaster_id: channel },
		body: {
			...common, cost: 1, is_enabled: true, is_max_per_stream_enabled: false,
			is_max_per_user_per_stream_enabled: true, max_per_user_per_stream: 3, is_global_cooldown_enabled: false,
		},
	});
	assert.equal(reward.value.perStream, 0);
	assert.equal(reward.value.perUser, 3);
	await assert.rejects(reward.publish(draft), /changed/);
	const edit = { ...reward.value, cost: 750, enabled: false, paused: true, perUser: 0, perStream: 25, cooldown: 90 };
	await reward.publish(edit);
	assert.deepEqual(calls[2], {
		path: endpoint, method: "PATCH", params: { broadcaster_id: channel, id: "ornament" },
		body: {
			...common, cost: 750, is_enabled: false, is_paused: true, is_max_per_stream_enabled: true, max_per_stream: 25,
			is_max_per_user_per_stream_enabled: false, is_global_cooldown_enabled: true, global_cooldown_seconds: 90,
		},
	});
	assert.deepEqual(reward.value, edit);
	assert.deepEqual(service(board).reward.value, edit);
});

test("An ambiguous creation must be reconciled before another write; titles are not IDs", async t => {
	const { board } = database(t);
	let data = [];
	const { reward, calls } = service(board, ({ method }) => {
		if (method === "POST") throw Error("lost reply");
		return { data };
	});
	const draft = preset("en");
	await reward.refresh();
	await assert.rejects(reward.publish(draft), /lost reply/);
	await assert.rejects(reward.publish(draft), /wait/);
	data = [managed({ title: draft.title }), managed({ id: "other", title: draft.title })];
	await assert.rejects(reward.refresh(), /multiple/);
	assert.ok(!reward.id());
	data = [data[0]];
	await reward.refresh();
	assert.equal(reward.id(), "ornament");
	await assert.rejects(reward.publish(draft), /changed/);
	assert.deepEqual(calls.map(call => call.method), ["GET", "POST", "GET", "GET"]);
});

test("A late refresh cannot overwrite a newer price; overlapping writes are blocked", async t => {
	const { board } = database(t);
	const stale = Promise.withResolvers();
	const patch = Promise.withResolvers();
	const { reward, calls } = service(board, ({ method }) => {
		if (method === "PATCH") return patch.promise;
		return reward.id() ? stale.promise : { data: [managed()] };
	});
	await reward.refresh();
	const refresh = reward.refresh();
	const publish = reward.publish({ ...reward.value, cost: 890 });
	await assert.rejects(reward.publish(reward.value), /busy/);
	patch.resolve({ data: [managed({ cost: 890 })] });
	await publish;
	stale.resolve({ data: [managed({ cost: 500 })] });
	await refresh;
	assert.equal(reward.value.cost, 890);
	assert.equal(service(board).reward.value.cost, 890);
	assert.deepEqual(calls.map(call => call.method), ["GET", "GET", "PATCH"]);
});

test("Polling fills an EventSub gap and confirms only matching, still-open purchases", async t => {
	const { board } = database(t);
	const open = redemption("open", { status: "UNFULFILLED", broadcaster_id: channel });
	delete open.broadcaster_user_id;
	const missed = { ...open, id: "missed" };
	const canceled = { ...open, id: "cancel", status: "CANCELED" };
	const done = { ...open, id: "done", status: "FULFILLED" };
	const { reward, calls } = service(board, ({ path, params, method }) => {
		if (path === endpoint) return { data: [managed()] };
		if (params.status) return { data: [open, missed] };
		if (method === "GET") return { data: [
			open, missed, canceled, done, { ...open, id: "unrequested" },
			{ ...done, status: "UNFULFILLED", broadcaster_id: other },
			{ ...canceled, status: "UNFULFILLED", reward: { id: "different" } },
		] };
		return { data: [open, missed].map(row => ({ ...row, status: "FULFILLED" })) };
	});
	await reward.refresh();
	for (const id of ["open", "cancel", "done"]) reward.receive(redemption(id));
	await reward.tick();
	assert.deepEqual(calls[1], {
		path: requests, method: "GET", body: undefined,
		params: { broadcaster_id: channel, reward_id: "ornament", status: "UNFULFILLED", sort: "OLDEST", first: "50" },
	});
	assert.equal(calls.length, 4);
	for (const call of calls.slice(2)) {
		const query = new URLSearchParams(call.params);
		assert.equal(call.path, requests);
		assert.equal(query.get("broadcaster_id"), channel);
		assert.equal(query.get("reward_id"), "ornament");
		const ids = call.method === "GET" ? ["cancel", "done", "missed", "open"] : ["missed", "open"];
		assert.deepEqual(query.getAll("id").sort(), ids);
	}
	assert.equal(calls[2].method, "GET");
	assert.equal(calls[3].method, "PATCH");
	assert.deepEqual(calls[3].body, { status: "FULFILLED" });
	assert.deepEqual(board.rows(channel).map(row => row.redemption), ["open", "done", "missed"]);
	assert.deepEqual(board.pending(channel, "ornament"), []);
});

test("Settlement batches 51 receipts as 50 plus 1 independently of the 20 visible slots", async t => {
	const { board } = database(t);
	const { reward, calls } = service(board, ({ params, method }) => {
		const ids = new URLSearchParams(params).getAll("id");
		const status = method === "PATCH" ? "FULFILLED" : "UNFULFILLED";
		return { data: ids.map(id => redemption(id, { status })) };
	});
	reward.set(remote(managed()));
	for (let i = 0; i < 51; i++) board.receive(channel, redemption(String(i)));
	const rows = board.rows(channel);
	assert.equal(rows.length, 20);
	await reward.settle();
	assert.equal(board.pending(channel, "ornament").length, 1);
	await reward.settle();
	assert.deepEqual(board.pending(channel, "ornament"), []);
	assert.deepEqual(board.rows(channel), rows);
	assert.deepEqual(calls.map(call => call.method), ["GET", "PATCH", "GET", "PATCH"]);
	assert.deepEqual(calls.map(call => new URLSearchParams(call.params).getAll("id").length), [50, 50, 1, 1]);
});

test("After a lost PATCH reply, restart checks Twitch before retrying and never duplicates the ball", async t => {
	const { board, restart } = database(t, true);
	const first = service(board, ({ method }) => {
		if (method === "PATCH") throw Error("lost reply");
		return { data: [redemption("one", { status: "UNFULFILLED" })] };
	});
	first.reward.set(remote(managed()));
	first.reward.receive(redemption("one"));
	const rows = board.rows(channel);
	await assert.rejects(first.reward.settle(), /lost reply/);
	assert.deepEqual(board.pending(channel, "ornament"), ["one"]);
	const reopened = restart();
	const second = service(reopened, () => ({ data: [redemption("one", { status: "FULFILLED" })] }));
	await second.reward.settle();
	await second.reward.settle();
	assert.deepEqual(second.calls.map(call => call.method), ["GET"]);
	assert.deepEqual(reopened.pending(channel, "ornament"), []);
	assert.deepEqual(reopened.rows(channel), rows);
});

test("A cancellation during PATCH wins over its late reply and a replayed purchase", async t => {
	const { board } = database(t);
	const patch = Promise.withResolvers();
	const { reward, calls } = service(board, ({ method }) => {
		if (method === "PATCH") return patch.promise;
		return { data: [redemption("one", { status: "UNFULFILLED" })] };
	});
	reward.set(remote(managed()));
	reward.receive(redemption("one"));
	const settling = reward.settle();
	await flush();
	assert.deepEqual(calls.map(call => call.method), ["GET", "PATCH"]);
	await reward.settle();
	reward.receive(redemption("one", { status: "canceled" }));
	patch.resolve({ data: [redemption("one", { status: "FULFILLED" })] });
	await settling;
	reward.receive(redemption("one"));
	assert.deepEqual(board.rows(channel), []);
	assert.deepEqual(board.pending(channel, "ornament"), []);
	assert.equal(calls.length, 2);
});

test("A delayed avatar updates all matching balls once; the overlay exposes no account data", async t => {
	const { board } = database(t);
	const image = Promise.withResolvers();
	const avatar = "data:image/png;base64,AAAA";
	const fetched = [];
	const { reward, lookups, changes } = service(board, null, {
		users: [{ id: "999", profile_image_url: "foreign" }, { id: "101", profile_image_url: "image" }],
		fetchImage: async url => { fetched.push(url); return image.promise; },
	});
	reward.set(remote(managed()));
	reward.receive(redemption("first", { user_name: "  Viewer" }));
	await flush();
	const row = board.rows(channel)[0];
	assert.deepEqual(portrait(row), {
		id: "ball-" + row.seq, initial: "V", slot: row.slot, size: row.size, drop: row.dropPx, hue: row.hue, avatar: "",
	});
	reward.receive(redemption("same-viewer"));
	reward.receive(redemption("different-viewer", { user_id: "202" }));
	const before = changes();
	image.resolve(avatar);
	await flush();
	assert.deepEqual(lookups, [[["id", "101"]]]);
	assert.deepEqual(fetched, ["image"]);
	assert.equal(changes(), before + 1);
	assert.equal(board.attach(channel, "101", "stale"), 0);
	reward.receive(redemption("cached"));
	const avatars = board.rows(channel).map(row => portrait(row).avatar);
	assert.deepEqual(avatars, [avatar, avatar, "", avatar]);
});

test("Late avatar results are discarded after cancellation or session shutdown", async t => {
	const { board } = database(t);
	for (const id of ["cancel", "shutdown"]) {
		let active = true;
		const image = Promise.withResolvers();
		const fetchImage = t.mock.fn(async () => image.promise);
		const { reward, changes } = service(board, null, {
			active: () => active, users: [{ id: "101", profile_image_url: "image" }], fetchImage,
		});
		reward.set(remote(managed()));
		reward.receive(redemption(id));
		await flush();
		assert.equal(fetchImage.mock.callCount(), 1);
		if (id === "cancel") reward.receive(redemption(id, { status: "canceled" }));
		else active = false;
		const before = changes();
		image.resolve("late");
		await flush();
		assert.equal(changes(), before);
		assert.deepEqual(board.rows(channel).map(row => row.avatar), active ? [] : [null]);
	}
});
