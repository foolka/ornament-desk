(() => {
	'use strict';

	const tree = document.querySelector('.js-tree');
	const ctx = tree.getContext('2d');
	const motion = matchMedia('(prefers-reduced-motion: reduce)');
	const slots = new Map();
	const anchor = 12;
	const glass = 520;
	const cap = 112;
	const enter = 1350;
	const leave = 350;
	let size = 1;
	let drop = 1;
	let showBow = true;
	let branch;
	let branchHeight = 39;
	let measured;
	let strip;
	let bow;
	let frame;

	// Stop repainting as soon as all ornaments have settled.
	function invalidate() {
		if (!frame) frame = requestAnimationFrame(paint);
	}

	// Late loads only request a new frame; they never restore old state.
	function load(url, previous) {
		if (!url) return null;
		if (previous?.getAttribute('src') === url) return previous;
		if (url !== './winter-atlas.png' && !/^\.\/media\/[\w-]+\.png$/.test(url)
			&& !url.startsWith('data:image/png;base64,')) return null;
		const image = new Image();
		image.onload = invalidate;
		image.src = url;
		return image;
	}

	const atlas = load('./winter-atlas.png');

	// Dimensions alone may be known before the image can be cached.
	function ready(image) {
		return image?.complete && image.naturalWidth > 0;
	}

	// Measure the actual needles once per image, including files saved by older versions.
	function visibleArea(image) {
		const width = image.naturalWidth;
		const height = image.naturalHeight;
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const g = canvas.getContext('2d', { willReadFrequently: true });
		g.drawImage(image, 0, 0);
		const pixels = g.getImageData(0, 0, width, height).data;
		canvas.width = 0;
		let left = width, right = -1, top = height, bottom = -1;
		for (let y = 0, p = 3; y < height; y++) {
			for (let x = 0; x < width; x++, p += 4) {
				if (pixels[p] < 4) continue;
				left = Math.min(left, x);
				right = Math.max(right, x);
				top = Math.min(top, y);
				bottom = y;
			}
		}
		return right < 0 ? null : [left, top, right - left + 1, bottom - top + 1];
	}

	// Scale uniformly, then reflect adjacent tiles so their edge pixels meet.
	function prepareBranch() {
		const image = ready(branch) ? branch : atlas;
		if (strip?.image === image && strip.height === branchHeight) return;
		if (measured?.image !== image) {
			measured = { image, area: image === atlas ? [0, 74, 1536, 118] : visibleArea(image) };
		}
		const area = measured.area;
		const height = area ? branchHeight : 39;
		strip = { image, height: branchHeight, depth: height };
		if (!area || (image === atlas && height === 39)) return;
		const canvas = document.createElement('canvas');
		canvas.width = tree.width;
		canvas.height = height;
		const g = canvas.getContext('2d');
		g.imageSmoothingQuality = 'high';
		const width = Math.max(1, Math.round(area[2] * height / area[3]));
		// Keep a whole central branch when only the edges need filling.
		const start = tree.width % width === 0 ? 0 : Math.floor((tree.width - width) / 2);
		for (let i = Math.floor(-start / width); start + i * width < tree.width; i++) {
			const mirror = i % 2 !== 0;
			const x = start + i * width;
			g.setTransform(mirror ? -1 : 1, 0, 0, 1, mirror ? x + width : x, 0);
			g.drawImage(image, ...area, 0, 0, width, height);
		}
		strip.canvas = canvas;
	}

	// Keep the original stock layout at its original height.
	function drawBranch() {
		if (strip.canvas) {
			ctx.drawImage(strip.canvas, 0, 0);
		} else {
			ctx.save();
			for (let side = 0; side < 2; side++) {
				ctx.drawImage(atlas, 0, 74, 1536, 118, -10, 0, 500, 39);
				ctx.drawImage(atlas, 0, 74, 1536, 118, 470, 0, 500, 39);
				ctx.translate(tree.width, 0);
				ctx.scale(-1, 1);
			}
			ctx.restore();
		}
		if (!showBow) return;
		if (ready(bow)) {
			const scale = Math.min(152 / bow.naturalWidth, 106 / bow.naturalHeight);
			const width = bow.naturalWidth * scale;
			ctx.drawImage(bow, (tree.width - width) / 2, 0, width, bow.naturalHeight * scale);
		} else {
			ctx.drawImage(atlas, 58, 488, 676, 472, 884, 0, 152, 106);
		}
	}

	// Cache each portrait, tinted glass and gold cap in atlas coordinates.
	function compose(row, avatar) {
		const sprite = document.createElement('canvas');
		sprite.width = 135;
		sprite.height = 160;
		const g = sprite.getContext('2d');
		g.imageSmoothingQuality = 'high';
		g.scale(.25, .25);
		g.translate(-860, -332);

		// Extend the portrait under the gold rim to cover the antialiased edge.
		g.save();
		g.beginPath();
		g.arc(1130, 704, 216, 0, Math.PI * 2);
		g.clip();
		g.fillStyle = '#183838';
		g.fillRect(914, 488, 432, 432);
		if (avatar) {
			const side = Math.min(avatar.naturalWidth, avatar.naturalHeight);
			const x = (avatar.naturalWidth - side) / 2;
			const y = (avatar.naturalHeight - side) / 2;
			g.drawImage(avatar, x, y, side, side, 914, 488, 432, 432);
		} else {
			g.fillStyle = '#fff4cb';
			g.font = 'bold 203px "Segoe UI", sans-serif';
			g.textAlign = 'center';
			const metrics = g.measureText(row.initial);
			const offset = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
			g.fillText(row.initial, 1130, 704 + offset, 350);
		}
		g.restore();

		g.filter = 'hue-rotate(' + row.hue + 'deg)';
		g.drawImage(atlas, 860, 444, 540, 528, 860, 444, 540, 528);
		g.filter = 'none';
		g.drawImage(atlas, 1050, 332, 168, 120, 1050, 332, 168, 120);
		return sprite;
	}

	// Keep the original half-scale layout, allowing for the largest neighbour and sway.
	function center(slot) {
		if (!showBow) return 48 + 96 * slot;
		const inset = Math.max(0, 81 * size / 4 + 4 - 19);
		const pitch = 91 - inset / 9;
		return slot < 10 ? 46 + pitch * slot : 1874 - pitch * (19 - slot);
	}

	// Animate from the branch, never through the top of the canvas.
	function hang(ball) {
		const { row, progress } = ball;
		const avatar = ready(ball.image) ? ball.image : null;
		if (!ball.sprite || ball.avatar !== avatar) {
			ball.sprite = compose(row, avatar);
			ball.avatar = avatar;
		}
		const base = row.size / 2;
		const diameter = base * size;
		const cord = (row.drop / 2 - anchor - base * cap / glass) * drop;
		const extra = strip.depth - 39;
		const clearance = extra > 0 ? strip.depth + diameter * cap / glass : strip.depth + 1;
		const top = Math.min(tree.height - diameter - 5,
			Math.max(clearance, anchor + cord + diameter * cap / glass + extra));
		const swing = Math.sin(progress * 5 * Math.PI) * (1 - progress);
		const reach = 1 - (1 - progress) ** 4;
		const scale = diameter / glass * (.6 + .4 * reach);
		const y = (top - anchor) * reach + 3 * swing;

		ctx.save();
		ctx.globalAlpha = Math.min(1, progress * 5);
		ctx.translate(center(row.slot), anchor);
		ctx.rotate(.025 * swing);
		const width = Math.max(1, 10 * scale);
		ctx.drawImage(atlas, 1129, 218, 10, 104, 4 * scale - width / 2, 0, width, Math.max(0, y - 100 * scale));
		// Exclude transparent atlas padding before the software rasterizer rounds the bounds.
		ctx.drawImage(ball.sprite, 2.5, 0, 130.25, 160, -260 * scale, y - cap * scale, glass * scale, 640 * scale);
		ctx.restore();
	}

	// Draw one snapshot, keeping cords behind the needles.
	function paint(now) {
		frame = null;
		if (!ready(atlas)) return;
		ctx.clearRect(0, 0, tree.width, tree.height);
		ctx.imageSmoothingQuality = 'high';
		prepareBranch();
		for (const [slot, ball] of slots) {
			const elapsed = motion.matches ? enter : now - (ball.time ?? now);
			ball.time = now;
			ball.progress = ball.leaving
				? Math.max(0, ball.progress - elapsed / leave)
				: Math.min(1, ball.progress + elapsed / enter);
			if (ball.leaving && !ball.progress) {
				slots.delete(slot);
				continue;
			}
			hang(ball);
			if (ball.leaving || ball.progress < 1) invalidate();
		}
		drawBranch();
	}

	// Apply a full snapshot without replaying entrances for late avatars or settings.
	window.renderTree = ({ settings = {}, rows = [] }) => {
		size = (settings.size ?? 100) / 100;
		drop = (settings.drop ?? 100) / 100;
		branchHeight = settings.branchHeight ?? 39;
		showBow = settings.bow !== false;
		branch = load(settings.branchUrl, branch);
		bow = load(settings.bowUrl, bow);

		const active = new Set();
		for (const row of rows) {
			active.add(row.id);
			let ball = slots.get(row.slot);
			if (ball?.row.id !== row.id) {
				ball = { progress: 0 };
				slots.set(row.slot, ball);
			}
			ball.leaving = false;
			if (ball.row?.initial !== row.initial || ball.row?.hue !== row.hue) ball.sprite = null;
			ball.row = { ...row };
			ball.image = load(row.avatar, ball.image);
		}
		for (const [slot, ball] of slots) {
			if (rows.some(row => row.slot === slot)) continue;
			if (active.has(ball.row.id)) slots.delete(slot);
			else if (!ball.leaving) {
				ball.leaving = true;
				ball.time = null;
			}
		}
		invalidate();
	};

	motion.addEventListener('change', invalidate);
})();
