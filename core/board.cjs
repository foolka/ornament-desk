"use strict";
const {DatabaseSync} = require("node:sqlite");
const {randomInt, randomBytes} = require("node:crypto");
const limit = 20;
const colors = [0,33,61,108,159,191,225,266,310];
const defaults = {size:100,drop:100,bow:true,branchHeight:39,branchUrl:"",bowUrl:""};

// The editor cannot provide arbitrary paths or external URLs.
function settings(input, current = defaults) {
	const out = {...current};
	for (const [key, min, max] of [["size",50,200],["drop",70,175]]) {
		const value = input[key];
		if (!Number.isInteger(value) || value < min || value > max) throw Error("invalid");
		out[key] = value;
	}
	if (typeof input.bow !== "boolean") throw Error("invalid");
	if (input.branchHeight!==undefined) {
		if (!Number.isInteger(input.branchHeight) || input.branchHeight<20 || input.branchHeight>120) throw Error("invalid");
		out.branchHeight=input.branchHeight;
	}
	out.bow = input.bow;
	return out;
}

// Fill the largest gaps first and reuse the oldest slot on a full branch.
function place(rows, pick = randomInt) {
	const slots = Array.from({length:limit},(_,slot) => slot);
	const distance = slots.map(slot => rows.length ? Math.min(...rows.map(r => Math.abs(r.slot-slot))) : 1);
	const free = slots.filter(i => distance[i] >= Math.max(...distance)*.7);
	const slot = rows.length >= limit ? rows[0].slot : free[pick(free.length)];
	const nearby = rows.filter(r => Math.abs(r.slot-slot) <= 1).map(r => r.hue);
	const palette = colors.filter(hue => !nearby.includes(hue));
	return {slot, size:68+pick(14), drop:84+pick(40), hue:palette[pick(palette.length)]};
}

// No Twitch identifiers or usernames in the source payload.
function portrait(row) {
	const {seq,slot,initial,size,dropPx,hue,avatar} = row;
	return {id:"ball-"+seq,slot,initial,size,drop:dropPx,hue,avatar:avatar || ""};
}

class Board {
	constructor(file) {
		this.db = new DatabaseSync(file);
		this.db.exec(`
			PRAGMA journal_mode=WAL;
			PRAGMA synchronous=FULL;
			CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS claims (
				channel TEXT NOT NULL, redemption TEXT NOT NULL, reward TEXT NOT NULL,
				status TEXT NOT NULL, PRIMARY KEY(channel,redemption)
			);
			CREATE TABLE IF NOT EXISTS balls (
				seq INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, redemption TEXT NOT NULL,
				viewer TEXT NOT NULL, name TEXT NOT NULL, initial TEXT NOT NULL,
				slot INTEGER NOT NULL, size INTEGER NOT NULL, dropPx INTEGER NOT NULL,
				hue INTEGER NOT NULL, avatar TEXT, UNIQUE(channel,slot)
			);
		`);
		if (!this.get("key")) this.set("key",randomBytes(24).toString("hex"));
	}
	get(key, fallback = null) {
		const row = this.db.prepare("SELECT value FROM meta WHERE key=?").get(key);
		return row ? JSON.parse(row.value) : fallback;
	}
	set(key,value) {
		this.db.prepare("INSERT OR REPLACE INTO meta VALUES (?,?)").run(key,JSON.stringify(value));
	}
	rows(channel) {
		return this.db.prepare("SELECT * FROM balls WHERE channel=? ORDER BY seq").all(channel);
	}
	// Persist the receipt and decoration together, before confirming the reward.
	receive(channel,event) {
		const {id,user_id:viewer,reward,status} = event;
		if (typeof id !== "string" || !id || !reward?.id || event.broadcaster_user_id !== channel) return false;
		const canceled = status === "canceled";
		if (!canceled && (!viewer || !["unfulfilled","fulfilled"].includes(status))) return false;
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const known = this.db.prepare("SELECT status FROM claims WHERE channel=? AND redemption=?").get(channel,id);
			let changed = false;
			if (canceled) {
				this.db.prepare("INSERT OR REPLACE INTO claims VALUES (?,?,?,?)").run(channel,id,reward.id,status);
				changed = !!this.db.prepare("DELETE FROM balls WHERE channel=? AND redemption=?").run(channel,id).changes;
			} else if (!known) {
				this.db.prepare("INSERT INTO claims VALUES (?,?,?,?)").run(channel,id,reward.id,status);
				const rows = this.rows(channel);
				const {slot,size,drop,hue} = place(rows);
				const name = String(event.user_name || event.user_login || "?").slice(0,64);
				const initial = Array.from(name.trim())[0] || "?";
				const avatar = rows.find(row => row.viewer === viewer && row.avatar)?.avatar || null;
				this.db.prepare("DELETE FROM balls WHERE channel=? AND slot=?").run(channel,slot);
				this.db.prepare("INSERT INTO balls(channel,redemption,viewer,name,initial,slot,size,dropPx,hue,avatar) VALUES (?,?,?,?,?,?,?,?,?,?)")
					.run(channel,id,viewer,name,initial,slot,size,drop,hue,avatar);
				changed = true;
			} else if (status === "fulfilled" && known.status === "unfulfilled") {
				this.confirm(channel,id);
			}
			this.db.exec("COMMIT");
			return changed;
		} catch (error) {
			this.db.exec("ROLLBACK");
			throw error;
		}
	}
	confirm(channel,id) {
		this.db.prepare("UPDATE claims SET status='fulfilled' WHERE channel=? AND redemption=? AND status='unfulfilled'").run(channel,id);
	}
	pending(channel,reward) {
		return this.db.prepare("SELECT redemption FROM claims WHERE channel=? AND reward=? AND status='unfulfilled' LIMIT 50")
			.all(channel,reward).map(r => r.redemption);
	}
	attach(channel,viewer,url) {
		return this.db.prepare("UPDATE balls SET avatar=? WHERE channel=? AND viewer=? AND avatar IS NULL").run(url,channel,viewer).changes;
	}
	remove(channel,seq) {
		if (seq === "all") this.db.prepare("DELETE FROM balls WHERE channel=?").run(channel);
		else this.db.prepare("DELETE FROM balls WHERE channel=? AND seq=?").run(channel,seq);
	}
	close() {
		this.db.close();
	}
}
module.exports = { Board,limit,defaults,settings,place,portrait };
