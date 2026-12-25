const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { attachTaskbar } = require("./taskbar.cjs");

const root = path.resolve(__dirname, "..");
const ui = pathToFileURL(path.join(root, "ui/index.html")).href;
const icon = path.join(root, "assets/icon.ico");
const minimum = { minWidth: 890, minHeight: 640 };

// Use the best intersecting work area, including displays left of the primary.
function windowBounds(saved, screen) {
	const valid = saved && [saved.x, saved.y, saved.width, saved.height].every(Number.isSafeInteger)
		&& saved.width > 0 && saved.height > 0;
	let best = 0;
	let area = screen.getPrimaryDisplay().workArea;
	if (valid) {
		for (const { workArea: rect } of screen.getAllDisplays()) {
			const dx = Math.min(rect.x + rect.width, saved.x + saved.width) - Math.max(rect.x, saved.x);
			const dy = Math.min(rect.y + rect.height, saved.y + saved.height) - Math.max(rect.y, saved.y);
			if (dx > 0 && dy > 0 && dx * dy > best) {
				best = dx * dy;
				area = rect;
			}
		}
	}
	const width = Math.max(minimum.minWidth, Math.min(valid ? saved.width : 1180, area.width));
	const height = Math.max(minimum.minHeight, Math.min(valid ? saved.height : 815, area.height));
	const x = best ? saved.x : area.x + Math.floor((area.width - width) / 2);
	const y = best ? saved.y : area.y + Math.floor((area.height - height) / 2);
	return {
		x: Math.min(area.x + area.width - width, Math.max(area.x, x)),
		y: Math.max(area.y, Math.min(area.y + area.height - height, y)),
		width, height,
	};
}

// A malformed window file should not prevent opening the dashboard.
function readWindow(file) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8")) || {};
	} catch {
		return {};
	}
}

// Only the dashboard itself may occupy the top-level frame.
function protect(contents) {
	contents.setWindowOpenHandler(() => ({ action: "deny" }));
	for (const name of ["will-navigate", "will-redirect"]) {
		contents.on(name, event => {
			if (event.url !== ui) event.preventDefault();
		});
	}
	contents.session.setPermissionRequestHandler((sender, permission, respond) => respond(false));
	contents.session.setPermissionCheckHandler(() => false);
}

// The caller owns the single-instance lock, page load and before-quit lifecycle.
function createShell({ profile, test = false, lang = "ru" }, electron = require("electron")) {
	const { app, BrowserWindow, ipcMain, Menu, screen, shell, Tray } = electron;
	const file = path.join(profile, "window.json");
	const skipTray = test && !process.argv.includes("--demo");
	const saved = readWindow(file);
	const win = new BrowserWindow({
		...windowBounds(saved.bounds, screen),
		...minimum,
		title: "Ornament Desk",
		show: false,
		frame: false,
		autoHideMenuBar: true,
		backgroundColor: "#181c1e",
		icon,
		webPreferences: {
			preload: path.join(root, "preload.cjs"),
			nodeIntegration: false,
			contextIsolation: true,
			sandbox: true,
			webSecurity: true,
			webviewTag: false,
		},
	});
	protect(win.webContents);
	const detachTaskbar = attachTaskbar({ app, shell, ipcMain, win, test });
	let maximized = saved.maximized === true;
	let firstShow = true;
	let closed = false;
	let timer;
	let tray;

	// Never replace the normal rectangle with a minimized or maximized one.
	function save() {
		if (win.isDestroyed() || firstShow) return;
		try {
			const data = { bounds: win.getNormalBounds(), maximized };
			fs.writeFileSync(file + ".tmp", JSON.stringify(data), { mode: 0o600 });
			fs.renameSync(file + ".tmp", file);
		} catch (error) {
			console.warn("Не удалось сохранить положение окна Ornament Desk:", error.code);
		}
	}

	// Coalesce move and resize events, then flush synchronously at shutdown.
	function scheduleSave() {
		if (closed || firstShow) return;
		clearTimeout(timer);
		timer = setTimeout(save, 300);
	}

	// Maximize only when actually opening, never at hidden tray startup.
	function show() {
		if (closed || win.isDestroyed()) return;
		if (win.isMinimized()) win.restore();
		if (firstShow && maximized) win.maximize();
		firstShow = false;
		win.show();
		win.focus();
	}

	// A tray failure must not leave an inaccessible background process.
	function start() {
		if (closed || !firstShow) return;
		if (!process.argv.includes("--start-tray") || (!tray && !skipTray)) show();
	}

	// Only the explicit tray command hides the dashboard.
	function command(key) {
		if (closed || win.isDestroyed()) return;
		switch (key) {
			case "minimize":
				win.minimize();
				break;
			case "maximize":
				if (win.isMaximized()) win.unmaximize();
				else win.maximize();
				break;
			case "tray":
				if (tray || skipTray) win.hide();
				else win.minimize();
				break;
			case "top":
				win.setAlwaysOnTop(!win.isAlwaysOnTop());
				break;
			case "quit":
				app.quit();
				return;
			case "state":
				break;
			default:
				throw Error("Неизвестная команда окна.");
		}
		return { maximized: win.isMaximized(), top: win.isAlwaysOnTop() };
	}

	// Let Electron finish closing the window after before-quit.
	function close() {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		save();
		detachTaskbar();
		tray?.destroy();
	}

	win.on("move", scheduleSave);
	win.on("resize", scheduleSave);
	win.on("maximize", () => {
		maximized = true;
		scheduleSave();
	});
	win.on("unmaximize", () => {
		maximized = false;
		scheduleSave();
	});
	win.on("close", event => {
		if (closed) return;
		// WM_CLOSE and Alt+F4 must exit even when the tray icon is present.
		event.preventDefault();
		setImmediate(() => {
			if (!closed) app.quit();
		});
	});

	// Rebuild only the tray menu, not the tray icon.
	function setLanguage(value) {
		if (!tray) return;
		const [open,exit] = {ru:["Открыть","Выход"],uk:["Відкрити","Вийти"],en:["Open","Exit"]}[value];
		tray.setContextMenu(Menu.buildFromTemplate([
			{ label: open+" Ornament Desk", click: show },
			{ label: exit, click: () => app.quit() },
		]));
	}
	if (!skipTray) {
		try {
			tray = new Tray(icon);
			tray.setToolTip("Ornament Desk");
			tray.on("click", show);
			tray.on("double-click", show);
			setLanguage(lang);
		} catch (error) {
			tray?.destroy();
			tray = null;
			console.warn("Не удалось создать значок в трее:", error.message);
		}
	}

	return { win, show, start, command, close, setLanguage };
}

module.exports = { createShell, windowBounds };
