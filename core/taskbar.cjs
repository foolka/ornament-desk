const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const name = "Ornament Desk";
const appId = "com.fermionaplay.ornamentdesk";
const trustedUrl = pathToFileURL(path.resolve(__dirname, "../ui/index.html")).href;

// Query Windows each time. Never infer a pin from a shortcut or a preference.
function createTaskbar({
	app, shell, win, test = false, native,
	platform = process.platform, exists = fs.existsSync, mkdir = fs.mkdirSync,
}) {
	let running;
	let disposed = false;

	// Only a user request can create or repair this copy's Start menu link.
	function shortcut(request) {
		const link = path.join(app.getPath("appData"), "Microsoft/Windows/Start Menu/Programs", name, name + ".lnk");
		const target = app.getPath("exe");
		const present = exists(link);
		if (present) {
			const saved = shell.readShortcutLink(link);
			if (path.resolve(saved.target).toLowerCase() !== path.resolve(target).toLowerCase())
				return "differentCopy";
			if (saved.appUserModelId === appId) return "ok";
		}
		if (!request) return "ok";
		if (!present) mkdir(path.dirname(link), { recursive: true });
		const saved = shell.writeShortcutLink(link, present ? "update" : "create", {
			target, cwd: path.dirname(target), appUserModelId: appId,
			description: name, icon: target, iconIndex: 0,
		});
		return saved ? "ok" : "unavailable";
	}

	// Release the pending WinRT operation on the thread that started it.
	function cancel() {
		try {
			native?.cancel();
		} catch {
			// The addon may already be unavailable during shutdown.
		}
	}

	// Keep Electron responsive while Windows waits for confirmation.
	async function operation(request) {
		if (test) return "testMode";
		if (disposed || win.isDestroyed()) return "unavailable";
		if (platform !== "win32" || !app.isPackaged) return "manual";
		if (request && !win.isFocused()) return "foreground";
		try {
			const link = shortcut(request);
			if (link !== "ok") return link;
			native ||= require("./taskbar-native.node");
			let state = native.begin(request, win.getNativeWindowHandle());
			const deadline = Date.now() + (request ? 120000 : 5000);
			while (state === "pending") {
				await new Promise(resolve => setTimeout(resolve, 80));
				if (disposed) return "unavailable";
				if (win.isDestroyed() || Date.now() >= deadline) {
					cancel();
					return "unavailable";
				}
				state = native.poll();
			}
			return state;
		} catch {
			cancel();
			return "unavailable";
		}
	}

	// Coalesce status checks and reject repeated pin clicks.
	function run(request) {
		if (running) return request ? Promise.resolve({ state: "busy" }) : running;
		running = operation(request).then(state => ({ state })).finally(() => {
			running = null;
		});
		return running;
	}

	// Stop polling before the window disappears.
	function close() {
		disposed = true;
		if (running) cancel();
	}

	return { status: () => run(false), pin: () => run(true), close };
}

// Reject child frames, other windows and navigated renderers.
function attachTaskbar({ ipcMain, win, ...options }) {
	const service = createTaskbar({ win, ...options });
	const handlers = {
		"desk:taskbarStatus": service.status,
		"desk:taskbarPin": service.pin,
	};
	for (const [channel, handle] of Object.entries(handlers)) {
		ipcMain.handle(channel, event => {
			if (
				win.isDestroyed() ||
				event.sender !== win.webContents ||
				event.senderFrame !== win.webContents.mainFrame ||
				event.senderFrame?.url !== trustedUrl
			) throw Error("Недопустимый источник запроса.");
			return handle();
		});
	}
	return () => {
		for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
		service.close();
	};
}

module.exports = { createTaskbar, attachTaskbar };
