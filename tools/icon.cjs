const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { TreePine } = require("lucide");

// Render the installed Lucide glyph at each Windows scale, without a browser.
const render = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore, WindowsBase
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$background = [Windows.Media.BrushConverter]::new().ConvertFromString('#08785E')
$white = [Windows.Media.Brushes]::White
foreach ($size in $inputData.sizes) {
	$visual = [Windows.Media.DrawingVisual]::new()
	$dc = $visual.RenderOpen()
	$radius = $size * 0.15
	$dc.DrawRoundedRectangle($background, $null, [Windows.Rect]::new(0, 0, $size, $size), $radius, $radius)
	$scale = $size / 32.0
	$dc.PushTransform([Windows.Media.TranslateTransform]::new($size / 8, $size / 8))
	$dc.PushTransform([Windows.Media.ScaleTransform]::new($scale, $scale))
	$pen = [Windows.Media.Pen]::new($white, 2)
	$pen.StartLineCap = $pen.EndLineCap = 'Round'
	foreach ($item in $inputData.glyph) {
		$a = $item[1]
		switch ($item[0]) {
			'path' {
				$dc.DrawGeometry($null, $pen, [Windows.Media.Geometry]::Parse($a.d))
			}
			'circle' {
				$dc.DrawEllipse($null, $pen, [Windows.Point]::new($a.cx, $a.cy), $a.r, $a.r)
			}
			default { throw 'Unsupported Lucide primitive' }
		}
	}
	$dc.Pop()
	$dc.Pop()
	$dc.Close()
	$bitmap = [Windows.Media.Imaging.RenderTargetBitmap]::new($size, $size, 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
	$bitmap.Render($visual)
	$encoder = [Windows.Media.Imaging.PngBitmapEncoder]::new()
	$encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
	$stream = [IO.MemoryStream]::new()
	$encoder.Save($stream)
	[Console]::WriteLine([Convert]::ToBase64String($stream.ToArray()))
	$stream.Dispose()
}
`;

// ICO directory entries point to independent 32-bit PNGs (0 means 256px).
function generateIcon() {
	const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
	const data = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", render], {
		windowsHide: true,
		input: JSON.stringify({ sizes, glyph: TreePine[2] }),
		encoding: "utf8",
	});
	const images = data.trim().split(/\s+/).map(line => Buffer.from(line, "base64"));
	if (images.length !== sizes.length) throw Error("Не удалось создать все размеры значка.");
	const header = Buffer.alloc(6 + 16 * images.length);
	header.writeUInt16LE(1, 2);
	header.writeUInt16LE(images.length, 4);
	let offset = header.length;
	for (const [i, png] of images.entries()) {
		const size = sizes[i];
		if (png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size || png[25] !== 6)
			throw Error("Неверный формат PNG.");
		const entry = 6 + i * 16;
		header[entry] = header[entry + 1] = size % 256;
		header.writeUInt16LE(1, entry + 4);
		header.writeUInt16LE(32, entry + 6);
		header.writeUInt32LE(png.length, entry + 8);
		header.writeUInt32LE(offset, entry + 12);
		offset += png.length;
	}
	const dir = path.resolve(__dirname, "../assets");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "icon.png"), images.at(-1));
	fs.writeFileSync(path.join(dir, "icon.ico"), Buffer.concat([header, ...images]));
}

if (require.main === module) generateIcon();
