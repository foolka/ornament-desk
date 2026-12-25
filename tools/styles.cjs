const path = require("node:path");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
// This Windows product uses the official native compiler, without watcher or fallback dependencies.
const compiler = path.join(root, "node_modules/sass-embedded-win32-x64/dart-sass/src");
execFileSync(
	path.join(compiler, "dart.exe"),
	[
		path.join(compiler, "sass.snapshot"),
		"ui/styles/main.scss",
		"ui/style.css",
		"--style=expanded",
		"--no-source-map",
	],
	{ cwd: root, stdio: "inherit", windowsHide: true },
);
