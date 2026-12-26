"use strict";
const $ = id => document.getElementById(id);
const all = query => document.querySelectorAll(query);
const t = key => (labels[key] || labels.failed)[["ru","uk","en"].indexOf(data.lang)];
const form = $("form");
const examples = Array.from("СНОВЫМГОДОМПРИВЕТЧАТ",(initial,slot)=>({
	id:"example-"+slot,slot,initial,size:70+slot*7%12,drop:86+slot*19%38,hue:slot*79%360,
}));
let data, previewMode, dirty=false, draftId, styleTimer, styleDraft, toastTimer, imageKind, confirmAction;
let pinned=false, lastLogin, activeTab="tree";

// Build UI elements without interpreting account data as markup.
function node(tag,cls,text) {
	const el=document.createElement(tag);
	el.className=cls;
	if (text!==undefined) el.textContent=text;
	return el;
}
function icon(key) {
	const el=lucide.createElement(lucide.icons[key]);
	el.classList.add("lucide");
	el.setAttribute("aria-hidden","true");
	return el;
}
function tool(symbol,label,action) {
	const el=node("button","b-tool");
	el.type="button";
	el.dataset.tip=label;
	el.append(icon(symbol));
	el.onclick=action;
	return el;
}
function toast(key) {
	clearTimeout(toastTimer);
	$("toast").textContent=t(key);
	$("toast").hidden=false;
	toastTimer=setTimeout(()=>{ $("toast").hidden=true; },3500);
}
async function run(key,value) {
	try { return await desk.run(key,value); }
	catch (error) {
		toast(error.message.split(": ").pop());
		return false;
	}
}
// Confirm destructive actions and Twitch writes without a native focus-stealing prompt.
function ask(title,detail,button,action) {
	$("question").textContent=title;
	$("detail").textContent=detail;
	$("accept").textContent=t(button);
	confirmAction=action;
	$("dialog").showModal();
}
function tab(key) {
	activeTab=key;
	for (const view of all("[data-page]")) view.hidden=view.dataset.page!==key;
	for (const button of all("[data-view]")) button.setAttribute("aria-pressed",String(button.dataset.view===key));
	$("link").type="password";
	if (key==="tree") draw();
}
function translate() {
	document.documentElement.lang=data.lang;
	$("lang").value=data.lang;
	for (const el of all("[data-t]")) el.textContent=t(el.dataset.t);
	for (const el of all("[data-tip]")) {
		el.title=t(el.dataset.tip);
		el.setAttribute("aria-label",el.title);
	}
}
// Read pin state from Windows, not a preference.
async function pin(request=false) {
	const button=$("pin");
	button.disabled=true;
	try {
		const result=await desk.pin(request);
		pinned=result.state==="pinned";
		button.classList.toggle("is-active",pinned);
		button.dataset.tip=pinned?"pinned":"pin";
		translate();
		if (request && !pinned) toast("notPinned");
	} finally { button.disabled=false; }
}
// Build independent file pickers with their own revert control.
function artRow(key) {
	const row=node("div","b-media");
	const image=node("div","b-media__image b-media__image--"+key);
	image.id=key;
	const text=node("div","b-media__body");
	const title=node("strong","b-media__title");
	title.dataset.t=key;
	const size=node("div","b-media__size");
	size.id=key+"-size";
	const prompt=node("button","b-media__prompt");
	prompt.type="button";
	const caption=node("span","");
	caption.dataset.t="aiPrompt";
	prompt.append(icon("Sparkles"),caption);
	prompt.onclick=()=>{
		const body=t(key+"Prompt");
		ask(t("aiPrompt")+" · "+t(key),body,"copyPrompt",async()=>{
			if (await run("copyPrompt",body)!==false) toast("copiedPrompt");
		});
	};
	text.append(title,size,prompt);
	const choose=node("button","b-button");
	choose.append(icon("ImagePlus"));
	const label=node("span","");
	label.dataset.t="choose";
	choose.append(label);
	choose.onclick=()=>{ imageKind=key; $("file").click(); };
	const reset=tool("RotateCcw","reset",()=>run("art",{kind:key,png:null}));
	reset.id=key+"-reset";
	row.append(image,text,choose,reset);
	$("media").append(row);
}
// Decode only selected bitmaps, never share file paths with the source.
async function importImage(file,kind) {
	if (!file) return;
	let bitmap;
	try {
		if (!["image/png","image/jpeg","image/webp"].includes(file.type) || file.size>12*1024*1024) throw Error();
		bitmap=await createImageBitmap(file);
		const scale=Math.min(1,4096/bitmap.width,2048/bitmap.height);
		const canvas=document.createElement("canvas");
		canvas.width=Math.max(1,Math.round(bitmap.width*scale));
		canvas.height=Math.max(1,Math.round(bitmap.height*scale));
		canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
		await run("art",{kind,png:canvas.toDataURL("image/png")});
	} catch { toast("image"); }
	finally { bitmap?.close(); }
}
function slider(key,min,max) {
	const label=node("label","b-range");
	const title=node("span","b-range__title");
	title.dataset.t=key;
	const value=node("output","b-range__value");
	value.id=key+"-value";
	const input=node("input","b-range__input");
	Object.assign(input,{id:key,min,max,type:"range",step:1});
	input.oninput=changeStyle;
	input.onchange=flush;
	label.append(title,value,input);
	$("ranges").append(label);
}
// Preview every input but persist only the final values of a drag.
function changeStyle() {
	styleDraft={size:+$("size").value,drop:+$("drop").value,branchHeight:+$("branchHeight").value,bow:$("bow").checked};
	draw();
	clearTimeout(styleTimer);
	styleTimer=setTimeout(flush,180);
}
function flush() {
	clearTimeout(styleTimer);
	if (!styleDraft) return;
	const current=styleDraft;
	void run("style",current).then(()=>{
		if (styleDraft===current) { styleDraft=null; draw(); }
	});
}
function draw() {
	if (!data) return;
	const settings={...data.tree.settings,...styleDraft};
	const tree={settings,rows:previewMode?examples:data.tree.rows};
	$("preview").contentWindow?.postMessage({tree},new URL(data.url).origin);
	$("example").setAttribute("aria-pressed",String(previewMode));
	$("current").setAttribute("aria-pressed",String(!previewMode));
	$("mode-name").textContent=t(previewMode?"sample":data.demo?"testing":"active");
	for (const key of ["branchHeight","size","drop"]) {
		$(key).value=settings[key];
		$(key+"-value").textContent=settings[key]+(key==="branchHeight"?" px":"%");
	}
	$("bow").checked=settings.bow;
	for (const key of ["branchUrl","bowUrl"]) {
		const custom=settings[key];
		$(key).style.backgroundImage=custom?"url("+new URL(custom,data.url).href+")":"";
		$(key).classList.toggle("is-custom",!!custom);
		$(key+"-reset").disabled=!custom;
		const dimensions=key==="branchUrl"?"1920 × "+settings.branchHeight:"152 × 106";
		$(key+"-size").textContent=t(custom?"custom":"stock")+" · "+dimensions;
	}
}
// Only the real board has remove controls.
function historyList() {
	$("clear").disabled=!data.history.length;
	$("empty").hidden=!!data.history.length;
	$("count").textContent=data.history.length+" / 20";
	$("history").replaceChildren(...data.history.map(row=>{
		const item=node("li","b-history__item");
		const ball=data.tree.rows.find(r=>r.id==="ball-"+row.seq);
		const face=node("span","b-history__face",ball?.initial || row.name[0]);
		if (ball?.avatar) {
			face.style.backgroundImage="url("+ball.avatar+")";
			face.textContent="";
		}
		const button=tool("X","remove",()=>ask(t("remove")+" · "+row.name,t("noRefund"),"remove",()=>run("remove",row.seq)));
		button.title=t("remove");
		button.setAttribute("aria-label",button.title);
		item.append(face,node("span","b-history__name",row.name),button);
		return item;
	}));
}
// Never let a background status update overwrite the form being edited.
function loadReward() {
	const reward=data.auth.reward || data.preset;
	draftId=reward.id;
	for (const el of form.elements) {
		if (!el.name) continue;
		if (el.type==="checkbox") el.checked=reward[el.name];
		else el.value=reward[el.name];
	}
	dirty=false;
	card();
}
function card() {
	$("swatch").style.backgroundColor=form.elements.color.value;
	for (const key of ["title","prompt"]) $(key).textContent=form.elements[key].value;
	$("price").textContent=new Intl.NumberFormat(data.lang).format(+form.elements.cost.value);
}
function authState() {
	const auth=data.auth;
	$("account-name").textContent=auth.login || t(auth.status==="auth"?"auth":auth.status==="connecting"?"connecting":"login");
	$("account").title=t(auth.status);
	$("auth-state").textContent=t(auth.status);
	$("binding").textContent=t(!auth.reward?"draft":auth.reward.paused?"pause":auth.reward.enabled?"enabled":"disabled");
	$("action").textContent=t(!auth.login?"login":auth.reward?"save":"create");
	$("pause").hidden=!auth.reward;
	$("publish").disabled=!!auth.login && !auth.ready;
	if (auth.status==="auth" && !$("dialog").open) account();
	if (auth.status!=="auth" && $("dialog").dataset.kind==="auth") $("dialog").close();
}
function account() {
	const auth=data.auth;
	if (auth.status==="auth") {
		ask(t("auth"),auth.code,"activate",()=>run("activate"));
		$("dialog").dataset.kind="auth";
		$("cancel").textContent=t("cancel");
	} else if (auth.login) ask(auth.login,t(auth.status),"logout",()=>run("logout"));
	else if (auth.status==="connecting") ask(t("connecting"),"","cancel",()=>run("logout"));
	else void run("login");
}
// Submit only the current channel and the explicitly confirmed specification.
async function publish(event) {
	event.preventDefault();
	if (!data.auth.login) return account();
	const input={id:draftId};
	for (const el of form.elements) {
		if (el.name) input[el.name]=el.type==="checkbox"?el.checked:el.type==="number"?el.valueAsNumber:el.value;
	}
	const login=data.auth.login;
	ask(t(input.id?"save":"create"),login+" · "+input.title+" · "+input.cost,"confirm",async()=>{
		if (login!==data.auth.login) return toast("changed");
		$("publish").disabled=true;
		try {
			if (await run("publish",input)!==false) {
				loadReward();
				toast(input.id?"saved":"created");
			}
		} finally { authState(); }
	});
}
function status(online) {
	$("status").classList.toggle("is-on",online);
	$("status").textContent=t(online?"online":"noSource");
}
// Mount the overlay only once, even on rapid status changes.
function render(next) {
	if (data && next.revision<data.revision) return;
	const previous=data;
	data=next;
	if (!previous) {
		previewMode=!data.history.length;
		$("preview").onload=draw;
		$("preview").src=data.url+"?editor=1";
		$("version").textContent="v"+data.version;
		$("link").value=data.url;
	}
	if (previous?.lang!==data.lang) translate();
	if (data.demo && !previous?.demo) previewMode=false;
	if (data.history.length && !previous?.history.length) previewMode=false;
	if (!dirty || (lastLogin && lastLogin!==next.auth.login) || draftId!==next.auth.reward?.id) loadReward();
	lastLogin=next.auth.login;
	authState();
	draw();
	historyList();
	status(data.online);
}

// Install permanent controls once, separate from Twitch and OBS status updates.
async function init() {
	lucide.createIcons();
	for (const [symbol,key] of [["Pin","top"],["PanelBottom","pin"],["ChevronsDown","tray"],["Minus","minimize"],["Square","maximize"],["X","close"]]) {
		const button=tool(symbol,key,async()=>{
			if (key==="pin") return pin(true);
			const result=await run("window",key==="close"?"tray":key);
			if (result) $("top").classList.toggle("is-active",result.top);
		});
		button.id=key;
		$("tools").append(button);
	}
	for (const button of all("[data-view]")) button.onclick=()=>tab(button.dataset.view);
	for (const key of ["branchUrl","bowUrl"]) artRow(key);
	$("file").onchange=()=>{
		void importImage($("file").files[0],imageKind);
		$("file").value="";
	};
	slider("branchHeight",20,120);
	slider("size",50,200);
	slider("drop",70,175);
	$("bow").onchange=()=>{ changeStyle(); flush(); };
	$("example").onclick=()=>{ previewMode=true; draw(); };
	$("current").onclick=()=>{ previewMode=false; draw(); };
	$("lang").onchange=()=>run("lang",$("lang").value);
	$("account").onclick=account;
	$("cancel").onclick=()=>{
		if ($("dialog").dataset.kind==="auth") void run("logout");
		$("dialog").close();
	};
	$("dialog").onclose=()=>{
		delete $("dialog").dataset.kind;
		$("cancel").textContent=t("back");
	};
	$("accept").onclick=()=>{
		$("dialog").close();
		void confirmAction();
	};
	$("test").onclick=$("obs-test").onclick=async()=>{
		previewMode=false;
		if (await run("test")!==false) toast("testing");
	};
	$("copy").onclick=async()=>{ if (await run("copy")!==false) toast("copied"); };
	$("reveal").onclick=()=>{ $("link").type=$("link").type==="password"?"text":"password"; };
	$("clear").onclick=()=>ask(t("clear"),t("noRefund"),"clear",()=>run("remove","all"));
	for (const name of ["cooldown","perStream","perUser"]) {
		const label=node("label","b-field");
		const title=node("span","");
		title.dataset.t=name;
		const field=node("input","b-input");
		Object.assign(field,{name,type:"number",min:0,max:name==="cooldown"?604800:1000000,required:true});
		label.append(title,field);
		$("limits").append(label);
	}
	form.oninput=()=>{ dirty=true; card(); };
	form.onsubmit=publish;
	$("undo").onclick=loadReward;
	desk.observe(render);
	render(await desk.run("state"));
	tab(activeTab);
	void pin();
	setInterval(async()=>status(await run("online")),2000);
}
init().catch(error=>console.error(error.message));
