"use strict";
const endpoint = "channel_points/custom_rewards";
const requests = endpoint + "/redemptions";
const presets = {
	ru:["Новогодний шар","Повесь на ветку шар со своей аватаркой! Последние 20 шаров остаются даже между стримами."],
	uk:["Новорічна кулька","Повісь на гілку кульку зі своїм аватаром! Останні 20 кульок залишаються між ефірами."],
	en:["Holiday ornament","Hang an ornament with your avatar on the branch! The last 20 stay up between streams."],
};

// Drafts are local. Creation always requires a deliberate action.
function preset(lang) {
	const [title,prompt] = presets[lang] || presets.ru;
	return {title,prompt,cost:500,color:"#C32244",enabled:true,paused:false,cooldown:0,perStream:0,perUser:0};
}

// Zero disables a limit; omit the corresponding positive-only Twitch field.
function fields(input, creating) {
	const title = String(input.title || "").trim();
	const prompt = String(input.prompt || "").trim();
	if (!title || title.length>45 || prompt.length>200 || !/^#[a-f\d]{6}$/i.test(input.color)
		|| !Number.isInteger(input.cost) || input.cost<1 || input.cost>1e9) throw Error("invalid");
	const body = {title,prompt,cost:input.cost,background_color:input.color,is_enabled:input.enabled === true,
		is_user_input_required:false,should_redemptions_skip_request_queue:false};
	if (!creating) body.is_paused = input.paused === true;
	for (const [key,flag,name,max] of [
		["perStream","is_max_per_stream_enabled","max_per_stream",1000000],
		["perUser","is_max_per_user_per_stream_enabled","max_per_user_per_stream",1000000],
		["cooldown","is_global_cooldown_enabled","global_cooldown_seconds",604800],
	]) {
		const value = input[key];
		if (!Number.isInteger(value) || value<0 || value>max) throw Error("invalid");
		body[flag] = value > 0;
		if (value) body[name] = value;
	}
	return body;
}

// Display the actual remote state, including changes from the Twitch dashboard.
function remote(row) {
	const limit = (config,field) => config?.is_enabled ? config[field] : 0;
	return {id:row.id,title:row.title,prompt:row.prompt || "",color:row.background_color,cost:row.cost,
		enabled:row.is_enabled,paused:row.is_paused,
		cooldown:limit(row.global_cooldown_setting,"global_cooldown_seconds"),
		perUser:limit(row.max_per_user_per_stream_setting,"max_per_user_per_stream"),
		perStream:limit(row.max_per_stream_setting,"max_per_stream")};
}

// One reward per account for this dedicated client. Do not adopt by name.
class Reward {
	constructor({channel,api,board,changed,active,fetchImage}) {
		Object.assign(this,{channel,api,board,changed,active,fetchImage});
		this.key = "reward:"+channel;
		this.value = board.get(this.key);
		this.identity = {broadcaster_id:channel};
		this.last = 0;
	}
	id() { return this.value?.id; }
	set(value) {
		if (!this.active()) return;
		this.board.set(this.key,value);
		this.value = value;
		this.changed();
	}
	async refresh() {
		if (this.writing) return;
		const revision = this.revision;
		const result = await this.api(endpoint,{...this.identity,only_manageable_rewards:"true"});
		if (!this.active() || this.writing || revision !== this.revision) return;
		if (!Array.isArray(result.data)) throw Error("api");
		const found = result.data.find(item => item.id === this.id()) || (result.data.length===1 ? result.data[0] : null);
		if (!found && result.data.length>1) throw Error("multiple");
		const value = found ? remote(found) : null;
		const first = !this.last;
		this.last = Date.now();
		if (JSON.stringify(this.value)!==JSON.stringify(value)) this.set(value);
		else if (first) this.changed();
	}
	async publish(input) {
		if (this.writing) throw Error("busy");
		if (!this.last) throw Error("wait");
		const id = this.id();
		if ((input.id || undefined) !== id) throw Error("changed");
		const body = fields(input,!id);
		this.writing = true;
		this.revision = (this.revision || 0)+1;
		try {
			const params = id ? {...this.identity,id} : this.identity;
			const result = await this.api(endpoint,params,body,id ? "PATCH" : "POST");
			const row = result.data?.[0];
			if (!row?.id || (id && row.id!==id) || row.broadcaster_id!==this.channel || !this.active()) throw Error("changed");
			this.set(remote(row));
		} catch (error) {
			// A lost POST response must be reconciled before another create.
			this.last = 0;
			throw error;
		} finally {
			this.writing = false;
		}
	}
	// Delayed or unrelated web socket events must not affect this branch.
	receive(event) {
		if (!this.active() || !this.id() || event?.reward?.id !== this.id() || !this.owns(event)) return;
		const status = String(event.status || "").toLowerCase();
		if (this.board.receive(this.channel,{...event,broadcaster_user_id:this.channel,status})) {
			this.changed();
			void this.avatars();
		}
	}
	// Helix and EventSub use different keys for the same channel.
	owns(row) {
		const ids = [row.broadcaster_user_id,row.broadcaster_id].filter(id => id!==undefined);
		return ids.length>0 && ids.every(id => id===this.channel);
	}
	// Load small, validated Twitch images separately from reward settlement.
	async avatars() {
		if (this.loading || !this.active()) return;
		this.loading = true;
		try {
			const ids = [...new Set(this.board.rows(this.channel).filter(row => !row.avatar).map(row => row.viewer))];
			if (!ids.length) return;
			const {data} = await this.api("users",ids.map(id => ["id",id]));
			for (const user of data) {
				if (!this.active()) return;
				if (!ids.includes(user.id) || !user.profile_image_url) continue;
				const url = await this.fetchImage(user.profile_image_url).catch(() => null);
				if (url && this.active() && this.board.attach(this.channel,user.id,url)) this.changed();
			}
		} catch { /* Initials stay visible until the next retry. */ }
		finally { this.loading = false; }
	}
	// Resolve an ambiguous PATCH before retrying, even after a restart.
	async settle() {
		if (this.settling || !this.id() || !this.active()) return;
		this.settling = true;
		try {
			const pending = this.board.pending(this.channel,this.id());
			if (!pending.length) return;
			const params = {...this.identity,reward_id:this.id()};
			const query = ids => [...Object.entries(params),...ids.map(id => ["id",id])];
			const latest = await this.api(requests,query(pending));
			if (!this.active() || this.id()!==params.reward_id) return;
			const ids = [];
			for (const row of latest.data) {
				if (!pending.includes(row.id) || row.reward?.id!==this.id() || !this.owns(row)) continue;
				if (row.status==="UNFULFILLED") ids.push(row.id);
				else this.receive(row);
			}
			if (!ids.length) return;
			const result = await this.api(requests,query(ids),{status:"FULFILLED"},"PATCH");
			if (this.active()) for (const row of result.data) this.receive(row);
		} finally {
			this.settling = false;
		}
	}
	// EventSub provides immediate placement. The oldest open requests fill any gap.
	async tick() {
		if (this.polling || !this.active()) return;
		this.polling = true;
		try {
			if (Date.now()-this.last>60000) await this.refresh();
			if (!this.id() || !this.active()) return;
			const reward_id = this.id();
			const result = await this.api(requests,{...this.identity,reward_id,status:"UNFULFILLED",sort:"OLDEST",first:"50"});
			if (!this.active() || reward_id!==this.id()) return;
			for (const event of result.data) this.receive(event);
			await this.settle();
			void this.avatars();
		} finally {
			this.polling = false;
		}
	}
}
module.exports = {Reward,fields,preset,remote};
