"use strict";
const { _electron, chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.resolve(__dirname,"..");
const artifacts = path.join(root,"artifacts");
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),"ornament-test-")));
const exe = process.env.ORNAMENT_EXE;
const errors = [];
let app,browser;

// Always run the isolated account-free mode, including in an installed binary.
async function launch(tray=false) {
	app=await _electron.launch({executablePath:exe || require("electron"),
		args:[...exe?[]:[root],"--test-mode",...tray?["--start-tray"]:[]],
		env:{...process.env,ORNAMENT_TEST_DATA:dir},timeout:20000});
	const page=await app.firstWindow();
	page.setDefaultTimeout(5500);
	page.on("pageerror",e=>errors.push(e.message));
	page.on("console",e=>{if (e.type()==="error") errors.push(e.text());});
	await page.waitForFunction(()=>document.getElementById("version").textContent);
	assert.equal(await app.evaluate(({app})=>app.getPath("userData")),dir);
	return page;
}

// Read real alpha, not just the existence of the canvas element.
function alpha() {
	const canvas=document.querySelector("canvas");
	const pixels=canvas.getContext("2d").getImageData(0,0,1920,240).data;
	let count=0;
	for(let i=3;i<pixels.length;i+=4) if(pixels[i]) count++;
	return count;
}

// Exercise both editor and independent browser source, including settings reload.
async function run() {
	fs.mkdirSync(artifacts,{recursive:true});
	const page=await launch();
	const shot=name=>page.screenshot({path:path.join(artifacts,name+".png")});
	const state=()=>page.evaluate(()=>window.desk.run("state"));
	const tab=key=>page.locator('[data-view="'+key+'"]').click();
	await page.frameLocator("#preview").locator("canvas").waitFor();
	const preview=page.frames().find(frame=>frame.url().includes("editor"));
	if (!preview) throw Error("No editor frame: "+errors.join(","));
	await preview.waitForFunction(()=>!!window.renderTree);
	const deadline=Date.now()+10000;
	let initial=0;
	do {
		await page.waitForTimeout(120);
		initial=await preview.evaluate(alpha);
	} while (initial<90000 && Date.now()<deadline);
	await page.waitForTimeout(1400);
	initial=await preview.evaluate(alpha);
	assert(initial>35000 && initial<270000,"preview transparency");
	assert(!(await state()).online);
	assert.equal((await state()).history.length,0);
	const checkLanguage=()=>page.evaluate(()=>{
		const el=document.getElementById("lang");
		const box=el.getBoundingClientRect();
		const icon=document.querySelector(".b-titlebar__arrow").getBoundingClientRect();
		return box.right-icon.right===12 && icon.width>0 &&
			document.elementFromPoint(icon.left+icon.width/2,icon.top+icon.height/2)===el;
	});
	assert(await checkLanguage());
	await app.evaluate(({clipboard})=>{ clipboard.writeText=text=>{globalThis.testCopy=text;}; });
	for(const lang of ["ru","uk","en"]) {
		await page.selectOption("#lang",lang);
		await page.waitForFunction(value=>document.documentElement.lang===value,lang);
		await tab("tree");
		for (const [index,dimensions] of ["1920 × 240","152 × 106"].entries()) {
			await page.locator(".b-media__prompt").nth(index).click();
			const body=await page.innerText("#detail");
			assert(body.includes(dimensions) && body.includes("PNG"));
			await shot(lang+"-prompt-"+index);
			await page.evaluate(()=>{document.getElementById("toast").hidden=true;});
			await page.click("#accept");
			await page.waitForFunction(()=>!document.getElementById("toast").hidden);
			assert.equal(await app.evaluate(()=>globalThis.testCopy),body);
		}
		await page.locator("#toast").waitFor({state:"hidden"});
		for(const key of ["tree","reward","obs"]) {
			await tab(key);
			await page.waitForTimeout(110);
			await shot(lang+"-"+key);
			assert(await page.evaluate(()=>document.querySelector(".l-body").scrollWidth<=document.querySelector(".l-body").clientWidth+1));
		}
	}
	await page.selectOption("#lang","ru");
	await tab("tree");
	const url=(await state()).url;
	const bin=[chromium.executablePath(),...[process.env.ProgramFiles,process.env["ProgramFiles(x86)"]].filter(Boolean)
		.flatMap(base=>[path.join(base,"Microsoft/Edge/Application/msedge.exe"),path.join(base,"Google/Chrome/Application/chrome.exe")])].find(file=>fs.existsSync(file));
	browser=await chromium.launch({executablePath:bin});
	const obs=await browser.newPage({viewport:{width:1920,height:240}});
	obs.on("pageerror",e=>errors.push(e.message));
	let outdated=true;
	await obs.route("**/client.js*",async route=>{
		if (!outdated) return route.continue();
		outdated=false;
		const fresh=await route.fetch();
		await route.fulfill({response:fresh,body:(await fresh.text()).replace(require("../package.json").version,"0.0.1")});
	});
	await obs.goto(url);
	await obs.waitForURL("**/?v="+require("../package.json").version,{timeout:6000});
	await obs.waitForFunction(()=>document.querySelector("canvas").getContext("2d").getImageData(960,20,1,1).data[3]>0,undefined,{timeout:4500});
	assert((await state()).online);
	const empty=await obs.evaluate(alpha);
	console.log("Alpha pixels, empty and sample:",empty,initial);
	assert(initial>empty+12000);
	await page.click("#test");
	await page.waitForTimeout(2550);
	assert((await obs.evaluate(alpha))>empty+320);
	assert.equal((await state()).history.length,0);
	await page.click("#bow");
	await page.locator("#size").focus();
	await page.keyboard.press("End");
	await page.locator("#drop").focus();
	await page.keyboard.press("Home");
	await page.waitForTimeout(450);
	const saved=(await state()).tree.settings;
	assert.deepEqual([saved.bow,saved.size,saved.drop],[false,200,70]);
	const branchChooser=page.waitForEvent("filechooser");
	await page.locator(".b-media").first().locator(".b-button").click();
	await (await branchChooser).setFiles(path.join(root,"assets/icon.png"));
	await page.waitForFunction(async()=>(await desk.run("state")).tree.settings.branchUrl.length>0);
	await page.waitForFunction(()=>document.getElementById("branchHeight").value==="96");
	await page.focus("#branchHeight");
	await page.keyboard.press("End");
	await page.waitForFunction(async()=>(await desk.run("state")).tree.settings.branchHeight===120);
	await page.waitForTimeout(1400);
	assert((await obs.evaluate(alpha))>60000);
	await page.click("#branchUrl-reset");
	await page.waitForFunction(async()=>!(await desk.run("state")).tree.settings.branchUrl);
	await page.waitForFunction(()=>document.getElementById("branchHeight").value==="39");
	await page.focus("#branchHeight");
	await page.keyboard.press("ArrowRight");
	await page.waitForFunction(async()=>(await desk.run("state")).tree.settings.branchHeight===40);
	await page.click("#bow");
	const chooser=page.waitForEvent("filechooser");
	await page.locator(".b-media").last().locator(".b-button").click();
	await (await chooser).setFiles(path.join(root,"assets/icon.png"));
	await page.waitForFunction(async()=>(await desk.run("state")).tree.settings.bowUrl.length>0);
	await page.click("#bowUrl-reset");
	await tab("reward");
	await page.fill('[name="title"]',"Local <test>");
	assert.equal(await page.textContent("#title"),"Local <test>");
	assert.equal(await page.locator("#title test").count(),0);
	await page.click("#undo");
	assert.equal(await page.inputValue('[name="cost"]'),"500");
	await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(890,640));
	for (const key of ["tree","reward","obs"]) {
		await tab(key);
		await shot("small-"+key);
		assert(await checkLanguage());
		assert(await page.evaluate(()=>document.querySelector(".l-body").scrollWidth<=document.querySelector(".l-body").clientWidth+1));
	}
	await app.close();
	app=null;
	const second=await launch(true);
	assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false);
	await app.evaluate(({app})=>app.emit("second-instance",{},[]));
	await second.waitForFunction(()=>!document.hidden);
	const restored=await second.evaluate(()=>desk.run("state"));
	assert.equal(restored.tree.settings.size,200);
	assert.equal(restored.tree.settings.drop,70);
	assert.equal(restored.tree.settings.branchHeight,40);
	assert.equal(restored.demo,false);
	assert.deepEqual(errors,[]);
	console.log("Languages, preview, imports, real overlay, isolated test and persistence OK");
}
run().catch(error=>{console.error(errors,error);process.exitCode=1;}).finally(async()=>{
	await browser?.close();
	await app?.close();
	if(path.dirname(dir)===fs.realpathSync.native(os.tmpdir()) && path.basename(dir).startsWith("ornament-test-"))
		fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
});
