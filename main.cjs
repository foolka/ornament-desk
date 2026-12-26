"use strict";
const {app,ipcMain,shell,nativeImage,safeStorage,clipboard,dialog} = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {randomBytes} = require("node:crypto");
const {createShell} = require("./core/shell.cjs");
const {Board,defaults,settings,portrait,place} = require("./core/board.cjs");
const {source} = require("./core/source.cjs");
const {session} = require("./core/session.cjs");
const {preset} = require("./core/reward.cjs");

const test = process.argv.includes("--test-mode");
const profile = test ? fs.realpathSync.native(process.env.ORNAMENT_TEST_DATA) : path.join(app.getPath("appData"),"OrnamentDesk");
if (test && (path.dirname(profile)!==fs.realpathSync.native(os.tmpdir()) || !path.basename(profile).startsWith("ornament-test-"))) {
	throw Error("Invalid test directory");
}
app.setPath("userData",profile);
app.setAppUserModelId("com.fermionaplay.ornamentdesk");
const entry = pathToFileURL(path.join(__dirname,"ui/index.html")).href;
let panel,board,twitch,server,closed=false,demo=null,expires;
let revision=0;

// Test a new ornament without writing to the channel history.
function tree() {
	const rows = board.rows(twitch.channel()).map(portrait);
	if (demo) {
		const at = rows.findIndex(item=>item.slot===demo.slot);
		if (at>=0) rows.splice(at,1);
		rows.push(demo);
	}
	return {settings:{...defaults,...board.get("settings",defaults)},rows};
}

// One snapshot per change. Preview reads and OBS pings never rewrite the board.
function snapshot() {
	const lang = board.get("lang","ru");
	return {revision,lang,version:app.getVersion(),auth:twitch.view(),preset:preset(lang),
		url:server.url,online:server.online(),tree:tree(),demo:Boolean(demo),
		history:board.rows(twitch.channel()).reverse().map(({seq,name})=>({seq,name}))};
}
function changed() {
	if (closed || !server) return;
	revision++;
	server.touch();
	if (!panel.win.isDestroyed()) panel.win.webContents.send("ornament:update",snapshot());
}
function testBall() {
	clearTimeout(expires);
	const rows = board.rows(twitch.channel());
	demo = {id:"test-"+Date.now(),initial:"★",avatar:"",...place(rows)};
	expires = setTimeout(()=>{ demo=null; changed(); },12000);
	changed();
}

// Persist only decoded, bounded PNGs under an opaque local filename.
function art({kind,png}) {
	if (!["branchUrl","bowUrl"].includes(kind)) throw Error("invalid");
	const current = board.get("settings",defaults);
	const previous = current[kind];
	let url = "";
	let height = defaults.branchHeight;
	if (png!==null) {
		if (typeof png!=="string" || png.length>16000000 || !png.startsWith("data:image/png;base64,")) throw Error("image");
		const bytes = Buffer.from(png.slice(22),"base64");
		if (bytes.length<24 || bytes.readUInt32BE(0)!==0x89504e47 || bytes.readUInt32BE(16)>4096 || bytes.readUInt32BE(20)>2048) throw Error("image");
		const image = nativeImage.createFromBuffer(bytes);
		if (image.isEmpty()) throw Error("image");
		// Keep native tile size and reserve room for portraits under taller artwork.
		const dimensions = image.getSize();
		height = Math.max(20,Math.min(96,Math.round(dimensions.height * Math.min(1,1920/dimensions.width))));
		url = "./media/"+randomBytes(16).toString("hex")+".png";
		fs.mkdirSync(path.join(profile,"media"),{recursive:true});
		fs.writeFileSync(path.join(profile,url),image.toPNG(),{flag:"wx"});
	}
	board.set("settings",{...current,[kind]:url,...(kind==="branchUrl"?{branchHeight:height}:{})});
	if (/^\.\/media\/[0-9a-f]{32}\.png$/.test(previous)) {
		try { fs.rmSync(path.join(profile,previous),{force:true}); } catch { /* A reader may still have the previous file open. */ }
	}
	changed();
}

// Only the trusted main frame can change settings or request Twitch operations.
function bind(actions) {
	ipcMain.handle("ornament:run",async (event,key,value)=>{
		const wc = panel.win.webContents;
		if (event.sender!==wc || event.senderFrame!==wc.mainFrame || event.senderFrame.url!==entry || !Object.hasOwn(actions,key))
			throw Error("invalid");
		try { return await actions[key](value); }
		catch (error) {
			const known = ["image","invalid","login","busy","changed","wait"];
			const code = {400:"checkReward",401:"expired",403:"denied",404:"changed",429:"rate"}[error.status];
			throw Error(code || (known.includes(error.message) ? error.message : "failed"));
		}
	});
}

// No private profile, channel data or network connection is used by test runs.
async function start() {
	board = new Board(path.join(profile,"ornaments.sqlite"));
	panel = createShell({profile,test,lang:board.get("lang","ru")});
	twitch = session({profile,board,changed,safeStorage,nativeImage,shell,test});
	server = await source({profile,board,test,read:tree});
	bind({
		state:snapshot,online:server.online,window:panel.command,
		copy:()=>clipboard.writeText(server.url),
		copyPrompt:text=>{
			if (typeof text!=="string" || !text || text.length>1500) throw Error("invalid");
			clipboard.writeText(text);
		},
		login:()=>{ if (!twitch.view().login) void twitch.start(true); },
		activate:()=>{ const s=twitch.view(); if (s.status==="auth") return shell.openExternal(s.url); },
		logout:twitch.logout,
		publish:input=>twitch.publish(input),
		test:testBall,
		remove:seq=>{
			if (seq!=="all" && !Number.isSafeInteger(seq)) throw Error("invalid");
			board.remove(twitch.channel(),seq);
			demo=null;
			changed();
		},
		style:input=>{
			board.set("settings",settings(input,board.get("settings",defaults)));
			changed();
		},
		art,
		lang:lang=>{
			if (!["ru","uk","en"].includes(lang)) throw Error("invalid");
			board.set("lang",lang);
			panel.setLanguage(lang);
			changed();
		},
	});
	await panel.win.loadURL(entry);
	panel.start();
	void twitch.start();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
	app.on("second-instance",(_,args)=>{ if (!args.includes("--start-tray")) panel?.show(); });
	app.on("before-quit",()=>{
		closed=true;
		clearTimeout(expires);
		twitch?.stop();
		server?.close();
		panel?.close();
		board?.close();
	});
	app.whenReady().then(start).catch(error=>{
		if (!test) dialog.showErrorBox("Ornament Desk",error.code==="EADDRINUSE" ?
			"Порт источника OBS занят. Закройте конфликтующее приложение." : "Проверьте доступ к профилю Ornament Desk.");
		else console.error(error);
		app.exit(1);
	});
}
