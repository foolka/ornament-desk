const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const overlay = path.resolve(__dirname, "../overlay");
const output = path.resolve(__dirname, "../artifacts/render");
const origin = "https://ornament.invalid";
const viewport = { width: 1920, height: 240 };
const rows = Array.from("СНОВЫМГОДОМПРИВЕТЧАТ", (initial, slot) => ({
	id: String(slot), slot, initial, avatar: "", size: 68 + slot * 9 % 14,
	drop: 84 + slot * 23 % 40, hue: slot * 109 % 360,
}));
const largest = rows.map(row => ({ ...row, size: 81, drop: 123 }));

// Prefer bundled Chromium, then an existing system browser with a temporary profile.
function launch() {
	const programs = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean);
	const executablePath = [
		chromium.executablePath(),
		...programs.flatMap(base => [
			path.join(base, "Microsoft/Edge/Application/msedge.exe"),
			path.join(base, "Google/Chrome/Application/chrome.exe"),
		]),
	].find(file => fs.existsSync(file));
	const args = process.argv.includes("--software") ? ["--disable-gpu"] : [];
	return chromium.launch({ executablePath, args });
}

// Route only the renderer and in-memory fixtures, never the real client.
async function serve(page, media, errors) {
	const atlas = Promise.withResolvers();
	page.on("pageerror", error => errors.push(error.message));
	page.on("console", message => {
		if (message.type() === "error") errors.push(message.text());
	});
	await page.route("**/*", async route => {
		const url = new URL(route.request().url());
		const name = url.pathname.slice(1);
		if (url.origin === origin) {
			if (name === "client.js") return route.fulfill({ contentType: "application/javascript", body: "" });
			if (name === "winter-atlas.png") await atlas.promise;
			if (["index.html", "overlay.css", "overlay.js", "winter-atlas.png"].includes(name))
				return route.fulfill({ path: path.join(overlay, name) });
			if (media.has(name)) return route.fulfill({ contentType: "image/png", body: media.get(name) });
		}
		errors.push(url.href);
		return route.abort();
	});
	await page.goto(origin + "/index.html", { waitUntil: "domcontentloaded" });
	await render(page);
	atlas.resolve();
	await page.waitForFunction(() => document.querySelector("canvas").getContext("2d").getImageData(0, 0, 1, 1).data[3] > 240);
}

// Reuse the supplied atlas for all image inputs, with no extra files.
async function samples() {
	const image = new Image();
	image.src = "./winter-atlas.png";
	await image.decode();
	// Extract a PNG sample without changing the drawing.
	function crop(x, y, w, h, width = w, height = h) {
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		canvas.getContext("2d").drawImage(image, x, y, w, h, 0, 0, width, height);
		return canvas.toDataURL();
	}
	return {
		branch: crop(32, 74, 1472, 118, 1920, 39),
		tile: crop(32, 74, 1472, 118, 480, 39),
		bow: crop(340, 708, 110, 106),
		avatar: crop(80, 70, 70, 70),
	};
}

// Synchronize with the renderer without sleeping.
async function render(page, settings = {}, data = rows) {
	await page.evaluate(state => {
		window.renderTree(state);
		return new Promise(requestAnimationFrame);
	}, { settings, rows: data });
}

// Measure independent silhouettes below the branch, not renderer coordinates.
function inspect() {
	const canvas = document.querySelector("canvas");
	const { width, height } = canvas;
	const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
	const alpha = (x, y) => data[(y * width + x) * 4 + 3];
	const spans = [];
	let top = 255;
	let last = -1;
	let span;
	for (let x = 0; x < width; x++) {
		top = Math.min(top, alpha(x, 0));
		let bottom = height - 1;
		while (bottom >= 39 && !alpha(x, bottom)) bottom--;
		last = Math.max(last, bottom);
		while (bottom >= 39 && alpha(x, bottom) < 96) bottom--;
		if (bottom < 39) {
			span = null;
			continue;
		}
		if (!span) {
			span = { left: x, bottom };
			spans.push(span);
		}
		span.right = x;
		span.bottom = Math.max(span.bottom, bottom);
	}
	for (const item of spans) {
		item.width = item.right - item.left + 1;
		const cx = (item.left + item.right + 1) / 2;
		const cy = item.bottom + 1 - item.width / 2;
		item.interior = 255;
		item.connection = 255;
		for (let y = 39; y <= item.bottom; y++) {
			let strongest = 0;
			for (let x = item.left; x <= item.right; x++) {
				strongest = Math.max(strongest, alpha(x, y));
				if (Math.hypot(x + .5 - cx, y + .5 - cy) <= item.width * .42)
					item.interior = Math.min(item.interior, alpha(x, y));
			}
			item.connection = Math.min(item.connection, strongest);
		}
	}
	return { width, height, top, last, spans };
}

// Catch overlaps, missing cords, cut edges and pinholes around the portrait.
async function checkLayout(page, settings = {}, data = rows) {
	const frame = await page.evaluate(inspect);
	assert.equal(frame.width, 1920);
	assert.equal(frame.height, 240);
	assert.ok(frame.top > 240 && frame.last < 239, JSON.stringify(frame));
	const balls = frame.spans;
	if (settings.bow !== false) {
		const [bow] = balls.splice(10, 1);
		assert.ok(bow?.left >= 884 && bow.right < 1036 && bow.bottom >= 100);
	}
	assert.equal(balls.length, 20, JSON.stringify(frame));
	for (const [slot, ball] of balls.entries()) {
		const diameter = data[slot].size * (settings.size ?? 100) / 200;
		const message = JSON.stringify({ slot, ball, settings });
		assert.ok(ball.left > 0 && ball.right < 1919, message);
		assert.ok(Math.abs(ball.width - diameter) <= 1.5, message);
		assert.ok(ball.interior > 230 && ball.connection > 20, message);
	}
	return balls;
}

// Verify actual page transparency and uniform fit with either limiting dimension.
async function checkViewport(page, width, height) {
	await page.setViewportSize({ width, height });
	const screenshot = await page.screenshot({ omitBackground: true });
	const dimensions = await page.evaluate(async png => {
		const image = new Image();
		image.src = "data:image/png;base64," + png;
		await image.decode();
		const copy = document.createElement("canvas");
		copy.width = image.width;
		copy.height = image.height;
		const ctx = copy.getContext("2d");
		ctx.drawImage(image, 0, 0);
		const top = ctx.getImageData(0, 0, image.width, 1).data.filter((_, index) => index % 4 === 3);
		const bottom = ctx.getImageData(0, image.height - 1, image.width, 1).data;
		const rect = document.querySelector("canvas").getBoundingClientRect();
		return [rect.width, rect.height, rect.left, rect.top, top.filter(a => a > 128).length, Math.max(...bottom)];
	}, screenshot.toString("base64"));
	const fit = Math.min(width, height * 8);
	assert.deepEqual(dimensions, [fit, fit / 8, (width - fit) / 2, 0, fit, 0]);
}

// Compare visible colours, allowing small differences in Chromium's rasterization.
function checkReset() {
	const ctx = document.querySelector("canvas").getContext("2d");
	const pixels = ctx.getImageData(0, 0, 1920, 240).data;
	let worst = 0;
	for (let y = 0; y < 240; y += 20) {
		for (let x = 0; x < 1920; x += 20) {
			let difference = 0;
			for (let j = y; j < y + 20; j++) {
				for (let i = x; i < x + 20; i++) {
					const p = (j * 1920 + i) * 4;
					const a = pixels[p + 3];
					const b = window.original[p + 3];
					difference += Math.abs(a - b);
					for (let k = p; k < p + 3; k++)
						difference += Math.abs(pixels[k] * a - window.original[k] * b) / 255;
				}
			}
			worst = Math.max(worst, difference / 1600);
		}
	}
	return worst;
}

// Compare whole frames through swaps, late avatars and a live reset.
async function checkImages(page, media) {
	const fixtures = await page.evaluate(samples);
	media.set("media/abc.png", Buffer.from(fixtures.branch.split(",")[1], "base64"));
	await page.evaluate(() => {
		window.original = document.querySelector("canvas").getContext("2d").getImageData(0, 0, 1920, 240).data;
	});
	const custom = { branchUrl: "./media/abc.png", bowUrl: fixtures.bow };
	await render(page, custom);
	await page.waitForFunction(async images => {
		const ctx = document.querySelector("canvas").getContext("2d");
		for (const [url, left, width] of [[images.branch, 0, 1920], [images.bow, 905, 110]]) {
			const image = new Image();
			image.src = url;
			await image.decode();
			const copy = document.createElement("canvas");
			copy.width = width;
			const ref = copy.getContext("2d");
			ref.drawImage(image, 0, 0);
			for (const x of [3, width - 4]) {
				const y = width === 1920 ? 5 : 40;
				const a = ctx.getImageData(left + x, y, 1, 1).data;
				const b = ref.getImageData(x, y, 1, 1).data;
				if (!a.every((v, i) => Math.abs(v - b[i]) <= 8)) return false;
			}
		}
		return true;
	}, fixtures);
	assert.ok(await page.evaluate(checkReset) > 20);
	await render(page, custom, rows.map(row => ({ ...row, avatar: fixtures.avatar })));
	await page.waitForFunction(() => {
		const [red, green] = document.querySelector("canvas").getContext("2d").getImageData(46, 59, 1, 1).data;
		return red > green + 40;
	});
	await page.screenshot({ path: path.join(output, "custom.png"), omitBackground: true });
	await render(page, { ...custom, bow: false });
	await checkLayout(page, { bow: false });
	await render(page);
	const difference = await page.evaluate(checkReset);
	assert.ok(difference < 3, "Default frame differs by " + difference);
}

// Compare actual pixels for a quarter-width tile and transparent padding on all sides.
async function checkBranch(page) {
	const { tile } = await page.evaluate(samples);
	const padded = await page.evaluate(async src => {
		const image = new Image();
		image.src = src;
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = 1920;
		canvas.height = 240;
		canvas.getContext("2d").drawImage(image, 110, 28);
		return canvas.toDataURL();
	}, tile);
	for (const branchUrl of [tile,padded]) {
		await render(page, { branchUrl, bow:false }, []);
		await page.waitForFunction(async src => {
			const image = new Image();
			image.src = src;
			await image.decode();
			const ref = document.createElement("canvas");
			ref.width=480;
			ref.height=39;
			const g=ref.getContext("2d");
			g.drawImage(image,0,0);
			const pixels=g.getImageData(0,0,480,39).data;
			const data=document.querySelector("canvas").getContext("2d").getImageData(0,0,1920,40).data;
			for (let x=0;x<1920;x++) {
				const dx=x%960 < 480 ? x%960 : 959-x%960;
				if (data[(39*1920+x)*4+3]) return false;
				for(let y=0;y<39;y+=4) {
					const a=4*(y*480+dx), b=4*(y*1920+x);
					if (Math.abs(pixels[a+3]-data[b+3])>4) return false;
					if (pixels[a+3]>240 && Math.abs(pixels[a+1]-data[b+1])>8) return false;
				}
			}
			return true;
		},tile,{timeout:4000});
		await render(page,{branchUrl,branchHeight:120,size:200,drop:175,bow:false},largest);
		const result=await page.evaluate(inspect);
		assert(result.last>200 && result.last<239);
		await render(page,{},[]);
	}
}

// Exercise the real frame loop with a deterministic clock.
async function checkMotion(page) {
	await render(page, { bow: false }, []);
	assert.equal((await page.evaluate(inspect)).last, 38);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	const now = new Date();
	await page.clock.install({ time: now });
	await page.clock.pauseAt(new Date(now.getTime() + 1000));
	const settings = { size: 200, drop: 175, bow: false };
	const update = data => page.evaluate(state => window.renderTree(state), { settings, rows: data });
	await update(largest);
	await page.clock.runFor(192);
	const moving = await page.evaluate(inspect);
	assert.equal(moving.spans.length, 20);
	await update(largest);
	await page.clock.runFor(1200);
	const settled = await checkLayout(page, settings, largest);
	assert.ok(moving.last < settled[0].bottom);
	await update([]);
	await page.clock.runFor(160);
	const leaving = await page.evaluate(inspect);
	assert.ok(leaving.last < settled[0].bottom && leaving.spans.length === 20);
	await update([{ ...largest[0], id: "replacement" }]);
	await page.clock.runFor(400);
	assert.equal((await page.evaluate(inspect)).spans.length, 1);
	await update([]);
	await page.clock.runFor(400);
	assert.equal((await page.evaluate(inspect)).last, 38);
}

// Run offline and keep review screenshots in this test's own directory.
async function main() {
	fs.mkdirSync(output, { recursive: true });
	const browser = await launch();
	try {
		const page = await browser.newPage({ viewport, reducedMotion: "reduce", serviceWorkers: "block" });
		const media = new Map();
		const errors = [];
		await serve(page, media, errors);
		await checkLayout(page);
		await page.screenshot({ path: path.join(output, "default.png"), omitBackground: true });
		await checkImages(page, media);
		await checkBranch(page);
		for (const size of [50, 100, 200]) {
			let previous;
			for (const drop of [70, 100, 175]) {
				await render(page, { size, drop, bow: false });
				await checkLayout(page, { size, drop, bow: false });
				const settings = { size, drop };
				await render(page, settings, largest);
				const balls = await checkLayout(page, settings, largest);
				if (previous) assert.ok(balls[0].bottom > previous);
				previous = balls[0].bottom;
			}
		}
		await page.screenshot({ path: path.join(output, "maximum.png"), omitBackground: true });
		for (const [w, h] of [[1920, 240], [3840, 480], [1280, 720], [1920, 120], [375, 667], [320, 80]])
			await checkViewport(page, w, h);
		await page.setViewportSize(viewport);
		await checkMotion(page);
		assert.deepEqual(errors, []);
		console.log("Ornament Desk: render OK (" + browser.version() + ")");
	} finally {
		await browser.close();
	}
}

main().catch(error => {
	console.error(error);
	process.exitCode = 1;
});
