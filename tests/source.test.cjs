"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {source} = require("../core/source.cjs");
const {Board} = require("../core/board.cjs");
const {version} = require("../package.json");

test("Only current read-only clients receive the board and update its heartbeat",async t=>{
	const board = new Board(":memory:");
	let reads = 0;
	const read = ()=>({rows:[{initial:"Q",id:++reads}]});
	const open = ()=>source({profile:__dirname,board,read,test:true});
	const src = await open();
	t.after(()=>{ src.close(); board.close(); });
	const {url} = src;
	assert.equal((await fetch(new URL("/",url))).status,404);
	for(const route of ["account.bin","../package.json","__proto__","media/x.png","constructor"]) {
		assert.equal((await fetch(url+route)).status,404);
	}
	const state = url+"state?version="+version;
	assert.equal((await fetch(state,{method:"POST"})).status,404);
	const old = await fetch(url+"state?version=0.0.1");
	assert.equal(old.status,409);
	assert.equal(await old.text(),version);
	assert.equal((await fetch(url+"?editor=1")).status,200);
	assert.equal(src.online(),false);
	assert.equal(reads,0);
	const first=await fetch(state);
	assert.equal(first.headers.get("cache-control"),"no-store");
	const {key}=await first.json();
	assert(src.online());
	assert.equal((await fetch(state+"&rev="+key)).status,204);
	assert.equal(reads,1);
	src.touch();
	const next=await (await fetch(state+"&rev="+key)).json();
	assert.notEqual(next.key,key);
	assert.equal(next.rows[0].id,2);
	const other=await open();
	t.after(()=>other.close());
	const restarted=await fetch(other.url+"state?version="+version+"&rev="+next.key);
	assert.equal(restarted.status,200);
	assert.notEqual((await restarted.json()).key,next.key);
});
