"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { verifyPackage } = require("./build.cjs");
const { version } = require("../package.json");

// Only archive the verified application folder, never a local profile.
function portable() {
	const release = path.resolve(__dirname,"../release");
	const source = path.join(release,"OrnamentDesk-win32-x64");
	verifyPackage(source);
	const file = path.join(release,"ornament-desk-"+version+"-windows-x64-portable.zip");
	execFileSync("tar.exe",["-a","-c","-f",file,"-C",source,"."],{windowsHide:true});
	const entries = execFileSync("tar.exe",["-tf",file],{encoding:"utf8",windowsHide:true}).split(/\r?\n/);
	if (!entries.includes("./OrnamentDesk.exe") || !entries.includes("./resources/app.asar")) throw Error("Invalid ZIP");
	const digest = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
	fs.writeFileSync(file+".sha256",digest+"  "+path.basename(file)+"\n");
	console.log(file);
}
portable();
