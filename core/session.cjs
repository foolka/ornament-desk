"use strict";
const fs = require("node:fs");
const path = require("node:path");
const {authorize, createApi, LoginError} = require("./twitch-auth.cjs");
const {listen} = require("./twitch-eventsub.cjs");
const {Reward} = require("./reward.cjs");
const {clientId} = require("../twitch-client.json");

// Only a Twitch-hosted image is downloaded. Never send an OAuth token to the CDN.
async function avatar(url, nativeImage, signal) {
	const target = new URL(url);
	if (target.protocol!=="https:" || target.port || target.username || target.password ||
		!["static-cdn.jtvnw.net","images.twitchcdn.net"].includes(target.hostname)) return;
	const response = await fetch(target,{redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(6000)])});
	if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) return;
	const chunks = [];
	let size = 0;
	for await (const chunk of response.body) {
		size += chunk.length;
		if (size>2*1024*1024) return;
		chunks.push(chunk);
	}
	const image = nativeImage.createFromBuffer(Buffer.concat(chunks));
	if (!image.isEmpty()) return image.resize({width:128,height:128,quality:"best"}).toDataURL();
}

// Own a single Twitch session; old callbacks are inert after sign-out.
function session({board,profile,changed,safeStorage,nativeImage,shell,test}) {
	const file = path.join(profile,"account.bin");
	let controller, reward, info = {status:"offline"}, timer, retry, validateAt = 0;
	let connection = "connecting";
	let channel = board.get("channel","");
	// Keep credentials in the protected Electron userData directory only.
	function save(value) {
		if (!safeStorage.isEncryptionAvailable()) throw new LoginError("storage");
		const bytes = safeStorage.encryptString(JSON.stringify(value));
		fs.writeFileSync(file+".tmp",bytes,{mode:0o600});
		fs.renameSync(file+".tmp",file);
	}
	function stop() {
		controller?.abort();
		clearInterval(timer);
		clearTimeout(retry);
		reward = null;
	}
	function logout() {
		stop();
		fs.rmSync(file,{force:true});
		info = {status:"offline"};
		channel = "";
		board.set("channel","");
		changed();
	}
	// Restore a saved account without ever showing a login browser on its own.
	async function start(manual = false) {
		if (test || (!manual && !fs.existsSync(file))) return;
		stop();
		controller = new AbortController();
		const {signal} = controller;
		const active = () => !signal.aborted;
		function update(status,extra = {}) {
			if (!active()) return;
			info = {status,...extra};
			changed();
		}
		function fail() {
			if (!active()) return;
			update("expired");
			stop();
		}
		update("connecting");
		let pair;
		try {
			if (!manual) {
				try { pair = JSON.parse(safeStorage.decryptString(fs.readFileSync(file))); }
				catch { throw new LoginError("storage"); }
			}
			const api = createApi({clientId,save,signal,fail},pair);
			if (manual) {
				const fresh = await authorize({clientId,signal,open:url=>shell.openExternal(url),
					status:(status,_,extra)=>update(status,extra)});
				api.accept(fresh);
			}
			const user = await api.validate();
			if (!active()) return;
			channel = user.user_id;
			board.set("channel",channel);
			validateAt = Date.now()+3300000;
			reward = new Reward({channel,board,api:api.helix,active,changed,fetchImage:url=>avatar(url,nativeImage,signal)});
			connection = "connecting";
			const account = {login:user.login};
			// Reconciliation and EventSub share the same idempotent receipt table.
			async function poll() {
				try {
					if (Date.now()>=validateAt) {
						await api.validate();
						if (!active()) return;
						validateAt = Date.now()+3300000;
					}
					await reward.tick();
					if (active() && info.status!==connection) update(connection,account);
				} catch (error) {
					if (active()) update(error.status===403 ? "denied" : "retry",account);
				}
			}
			update(connection,account);
			listen({id:channel,helix:api.helix,signal,fail,
				status:(state,_,detail)=>{
					connection = detail?.partial ? "retry" : state;
					if (active()) update(connection,account);
				},
				notify:({type,event})=>{
					if (!active() || !/^channel\.channel_points_custom_reward_redemption\.(add|update)$/.test(type)) return;
					try {
						reward.receive(event);
						void reward.settle().catch(()=>update("retry",account));
					} catch { update("retry",account); }
				}});
			timer = setInterval(poll,15000);
			void poll();
		} catch (error) {
			if (!active()) return;
			if (error instanceof LoginError || manual) {
				update(error.message==="storage" ? "storage" : "expired");
				stop();
			} else {
				update("retry");
				stop();
				retry = setTimeout(()=>void start(),20000);
			}
		}
	}
	return {
		start,stop,logout,
		view:()=>({...info,ready:Boolean(reward?.last),reward:reward?.value || null}),
		channel:()=>channel,
		async publish(input) {
			if (!reward) throw Error("login");
			try { await reward.publish(input); }
			catch (err) {
				if (!reward?.last) await reward?.refresh().catch(()=>{});
				throw err;
			}
		},
	};
}
module.exports = {session,avatar};
