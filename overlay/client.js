(() => {
	"use strict";
	const version = "__VERSION__";
	let revision = "";
	// Editor samples never count as a connected OBS browser.
	if (new URLSearchParams(location.search).has("editor") && parent !== window) {
		window.addEventListener("message",event => {
			if (event.source === parent && ["null","file://"].includes(event.origin) && event.data?.tree) window.renderTree(event.data.tree);
		});
		return;
	}
	// Poll a lightweight revision, keeping the last good frame through outages.
	async function poll() {
		let delay = 1000;
		try {
			const query = new URLSearchParams({version,rev:revision});
			const res = await fetch("./state?"+query,{cache:"no-store",signal:AbortSignal.timeout(4500)});
			if (res.status === 409) {
				const next = await res.text();
				if (/^\d+\.\d+\.\d+$/.test(next) && next !== version) {
					location.replace("./?v="+next);
					return;
				}
			}
			if (res.status === 200) {
				const data = await res.json();
				window.renderTree(data);
				revision = data.key;
			}
		} catch {
			delay = 2000;
		} finally {
			setTimeout(poll,delay);
		}
	}
	poll();
})();
