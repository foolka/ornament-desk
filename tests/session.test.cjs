"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {clientId} = require("../twitch-client.json");
const {session} = require("../core/session.cjs");
const {Board,portrait} = require("../core/board.cjs");
const {preset} = require("../core/reward.cjs");

// Drive the real session, socket, REST reconciliation and avatar storage together.
test("Create, redeem, deliver twice, fetch portrait, fulfill once and sign out",async t=>{
	const profile = fs.mkdtempSync(path.join(os.tmpdir(),"ornament-test-"));
	const board = new Board(":memory:");
	const art = fs.readFileSync(path.resolve(__dirname,"../assets/icon.png"));
	const avatar = "data:image/png;base64,"+art.toString("base64");
	const owner = "720", viewer = "435";
	const event = {broadcaster_user_id:owner,user_id:viewer,user_name:"Viewer",reward:{id:"r"},id:"purchase",status:"unfulfilled"};
	const {broadcaster_user_id,...data} = event;
	const receipt = {...data,broadcaster_id:owner};
	const views = [];
	let ws,settled=0,requested=0;
	const json = value=>Response.json({data:[value]});
	class Socket {
		constructor() { ws=this; }
		sendEvent(metadata,payload) { this.onmessage({data:JSON.stringify({metadata,payload})}); }
		close() { this.closed=true; }
	}
	t.mock.property(globalThis,"WebSocket",Socket);
	t.mock.method(globalThis,"fetch",async(target,options)=>{
		const url = new URL(target);
		const body = typeof options.body==="string" ? JSON.parse(options.body) : {};
		if(url.hostname==="static-cdn.jtvnw.net") {
			assert.equal(options.headers,undefined);
			requested++;
			return new Response(art,{headers:{"Content-Type":"image/png"}});
		}
		switch(url.pathname) {
			case "/oauth2/validate":
				return Response.json({client_id:clientId,user_id:owner,login:"owner",scopes:["channel:manage:redemptions"]});
			case "/helix/channel_points/custom_rewards":
				if(options.method==="GET") return Response.json({data:[]});
				assert.equal(options.method,"POST");
				return json({...body,broadcaster_id:owner,id:"r"});
			case "/helix/eventsub/subscriptions":
				return json({...body,status:"enabled"});
			case "/helix/users":
				assert.deepEqual(url.searchParams.getAll("id"),[viewer]);
				return json({id:viewer,profile_image_url:"https://static-cdn.jtvnw.net/sample.png"});
			case "/helix/channel_points/custom_rewards/redemptions":
				assert.deepEqual(url.searchParams.getAll("id"),["purchase"]);
				if(options.method==="PATCH") {
					settled++;
					assert.equal(board.rows(owner).length,1);
					return json({...receipt,status:body.status});
				}
				return json({...receipt,status:"UNFULFILLED"});
			default: throw Error("unexpected request");
		}
	});
	const file=path.join(profile,"account.bin");
	fs.writeFileSync(file,JSON.stringify({clientId,accessToken:"sample",userId:owner}));
	const current = session({board,profile,changed:()=>views.push(current.view()),
		safeStorage:{decryptString:buf=>buf.toString()},
		nativeImage:{createFromBuffer:bytes=>({isEmpty:()=>!bytes.equals(art),resize:()=>({toDataURL:()=>avatar})})}});
	t.after(()=>{
		current.stop();
		board.close();
		fs.rmSync(profile,{recursive:true,force:true});
	});
	await current.start();
	ws.sendEvent({message_type:"session_welcome"},{session:{id:"session",status:"connected"}});
	await new Promise(resolve=>setImmediate(resolve));
	assert(views.some(view=>view.ready));
	assert.equal(current.view().status,"connected");
	await current.publish(preset("en"));
	for(const message_id of ["a","b"]) ws.sendEvent({message_type:"notification",message_id,
		subscription_type:"channel.channel_points_custom_reward_redemption.add"},{event});
	await new Promise(resolve=>setImmediate(resolve));
	assert.equal(settled,1);
	assert.equal(requested,1);
	assert.deepEqual(board.pending(owner,"r"),[]);
	const rows=board.rows(owner);
	assert.equal(rows.length,1);
	assert.equal(portrait(rows[0]).avatar,avatar);
	current.logout();
	assert.equal(ws.closed,true);
	assert(!fs.existsSync(file));
	assert.equal(board.rows(current.channel()).length,0);
	assert.equal(board.rows(owner).length,1);
});
