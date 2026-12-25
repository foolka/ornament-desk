"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const {randomUUID} = require("node:crypto");
const {version} = require("../package.json");

const types = {"index.html":"text/html","client.js":"text/javascript","overlay.js":"text/javascript",
	"overlay.css":"text/css","winter-atlas.png":"image/png"};

// An opaque URL gives read-only access to this one overlay.
async function source({profile,board,read,test=false}) {
	const prefix = "/" + board.get("key") + "/";
	const session = randomUUID();
	let revision = 1, seen = 0, port;
	const server = http.createServer((req,res) => {
		res.setHeader("Cache-Control","no-store");
		res.setHeader("X-Content-Type-Options","nosniff");
		res.setHeader("Referrer-Policy","no-referrer");
		res.setHeader("Content-Security-Policy","default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'self'; connect-src 'self'; base-uri 'none'");
		const send = (status,type,body) => {
			res.writeHead(status,{"Content-Type":type});
			res.end(body);
		};
		const missing = () => send(404,"text/plain","Not found");
		if (req.method!=="GET" || req.headers.host!=="127.0.0.1:"+port || !req.url.startsWith(prefix)) return missing();
		const [route,query] = req.url.slice(prefix.length).split("?");
		const file = route || "index.html";
		const params = new URLSearchParams(query);
		if (file==="state") {
			if (params.get("version")!==version) return send(409,"text/plain",version);
			seen = Date.now();
			const key = session+"-"+revision;
			if (params.get("rev")===key) return send(204,"text/plain");
			return send(200,"application/json",JSON.stringify({key,...read()}));
		}
		let asset, type;
		if (Object.hasOwn(types,file)) {
			asset = path.join(__dirname,"../overlay",file);
			type = types[file];
		} else if (/^media\/[a-f0-9]{32}\.png$/.test(file)) {
			asset = path.join(profile,file);
			type = "image/png";
		} else return missing();
		fs.readFile(asset,(error,content) => {
			if (error) return missing();
			if (file==="client.js") content = content.toString().replace("__VERSION__",version);
			send(200,type,content);
		});
	});
	// Prefer a stable port, retry a conflict only before the first setup.
	const saved = board.get("port");
	const listen = value => new Promise((resolve,reject) => {
		server.once("error",reject);
		server.listen(value,"127.0.0.1",() => {
			server.off("error",reject);
			resolve(server.address().port);
		});
	});
	try { port = await listen(test ? 0 : saved || 18437); }
	catch (error) {
		if (saved || error.code!=="EADDRINUSE") throw error;
		port = await listen(0);
	}
	if (!saved && !test) board.set("port",port);
	const url = "http://127.0.0.1:"+port+prefix;
	return {
		url, online:()=>Date.now()-seen<5500,
		touch:()=>{ revision++; },
		close:()=>{ server.close(); server.closeAllConnections(); },
	};
}
module.exports = {source};
