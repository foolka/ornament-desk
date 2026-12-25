const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { buildTaskbar } = require("../native/build.cjs");
const pkg = require("../package.json");

const root = path.resolve(__dirname, "..");
const runtime = new Set([
	"assets", "core", "ui", "overlay", "node_modules", "twitch-client.json",
	"main.cjs", "preload.cjs", "package.json",
]);

// Keep build tools, tests, private local files and previous releases outside the ASAR.
function ignore(file) {
	const first = file.replaceAll("\\", "/").replace(/^\//, "").split("/")[0];
	return Boolean(first && !runtime.has(first));
}

// Validate the actual release, including the unpacked Node-API binary.
function verifyPackage(dir) {
	const asar = require("@electron/asar");
	const archive = path.join(dir, "resources/app.asar");
	fs.accessSync(path.join(dir, "OrnamentDesk.exe"));
	const manifest = JSON.parse(asar.extractFile(archive, "package.json"));
	if (manifest.name !== pkg.name || manifest.version !== pkg.version)
		throw Error("Версия сборки Ornament Desk не соответствует package.json.");
	for (const file of [
		"main.cjs", "preload.cjs", "core/shell.cjs", "core/taskbar.cjs", "ui/index.html",
		"ui/style.css", "overlay/index.html", "overlay/winter-atlas.png", "twitch-client.json", "assets/icon.ico", "assets/icon.png",
		...Object.keys(pkg.dependencies).map(name => "node_modules/" + name + "/package.json"),
	]) {
		if (!asar.statFile(archive, path.normalize(file)).size) throw Error("Пустой файл: " + file);
	}
	const addon = path.join("core", "taskbar-native.node");
	const record = asar.statFile(archive, addon);
	const bytes = fs.readFileSync(path.join(archive + ".unpacked", addon));
	const hash = createHash("sha256").update(bytes).digest("hex");
	if (!record.unpacked || !bytes.length || record.integrity?.hash !== hash)
		throw Error("Не пройдена проверка модуля панели задач.");
}

// Produce a local Windows x64 package, never install or launch it here.
async function build() {
	const { packager } = require("@electron/packager");
	execFileSync(process.execPath, [path.join(root, "tools/styles.cjs")], {
		cwd: root, stdio: "inherit", windowsHide: true,
	});
	buildTaskbar();
	const icon = path.join(root, "assets/icon.ico");
	const [built] = await packager({
		dir: root,
		name: "OrnamentDesk",
		executableName: "OrnamentDesk",
		appVersion: pkg.version,
		electronVersion: pkg.devDependencies.electron,
		platform: "win32",
		arch: "x64",
		out: path.join(root, "release"),
		overwrite: true,
		asar: { unpack: "**/*.node" },
		prune: true,
		icon,
		ignore,
		win32metadata: {
			CompanyName: pkg.author,
			FileDescription: pkg.productName,
			ProductName: pkg.productName,
		},
	});
	fs.copyFileSync(icon, path.join(built, "resources/app.ico"));
	for (const file of ["README.md", "CHANGELOG.md", "LICENSE", "THIRD_PARTY_NOTICES.md"]) {
		fs.copyFileSync(path.join(root, file), path.join(built, file === "LICENSE" ? "LICENSE.app.txt" : file));
	}
	verifyPackage(built);
	console.log(built);
}

module.exports = { ignore, verifyPackage };
if (require.main === module) build().catch(error => {
	console.error(error);
	process.exitCode = 1;
});
