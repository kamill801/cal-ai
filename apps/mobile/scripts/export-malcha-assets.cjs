// Cuts the 7 app poses out of the approved Malcha pose sheet (ChatGPT image, 2026-12-15)
// into 512px transparent PNGs. Run: node scripts/export-malcha-assets.cjs

const path = require("node:path");
const Jimp = require("jimp-compact");
const root = path.resolve(__dirname, "../assets/mascot");
const sheetPath = path.join(root, "source", "malcha-pose-sheet-v1.png");
const srcDir = path.join(root, "source"), outDir = root;
const poses = ["welcome", "meal", "analysis", "workout", "progress", "coach", "celebrate"]; // sheet cells 0..6
const CW = 384, CH = 512, SIZE = 512, PAD = 24;

// crop windows measured from the sheet's column occupancy (poses are not on an exact grid)
const WINDOWS = {
  welcome: [20, 0, 385], meal: [405, 0, 382], analysis: [787, 0, 376], workout: [1163, 0, 373],
  progress: [30, 512, 406], coach: [436, 512, 342, true], celebrate: [778, 512, 412],
};
function cutCell(sheet, pose) {
  const [cx, cy, CWp, largestOnly] = WINDOWS[pose];
  const img = sheet.clone().crop(cx, cy, CWp, CH);
  const d = img.bitmap.data, W = CWp, H = CH, n = W * H;
  const px = (i) => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]];
  const bgLike = (i) => { const [r, g, b] = px(i); const mn = Math.min(r, g, b), mx = Math.max(r, g, b); return mn >= 195 && mx - mn <= 30; };
  // flood fill background from the cell border
  const bg = new Uint8Array(n), stack = [];
  for (let x = 0; x < W; x++) stack.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) stack.push(y * W, y * W + W - 1);
  while (stack.length) {
    const i = stack.pop(); if (bg[i] || !bgLike(i)) continue; bg[i] = 1;
    const x = i % W, y = (i / W) | 0;
    if (x > 0) stack.push(i - 1); if (x < W - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - W); if (y < H - 1) stack.push(i + W);
  }
  // foreground components; drop ones touching the cell edge (neighbour leakage) and specks
  const comp = new Int32Array(n).fill(-1), keep = new Uint8Array(n), comps = [];
  for (let s = 0; s < n; s++) {
    if (bg[s] || comp[s] >= 0) continue;
    const members = [], q = [s]; comp[s] = s; let edge = false;
    while (q.length) {
      const i = q.pop(); members.push(i); const x = i % W, y = (i / W) | 0;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) edge = true;
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1])
        if (j >= 0 && !bg[j] && comp[j] < 0) { comp[j] = s; q.push(j); }
    }
    if (!edge && members.length >= 30) comps.push(members);
  }
  // coach: a stray confetti piece from the neighbouring pose sits in its window
  const kept = largestOnly ? [comps.sort((a, b) => b.length - a.length)[0]] : comps;
  for (const m of kept) for (const i of m) keep[i] = 1;
  // soft pixels are kept only next to kept artwork or in the contact-shadow band under it,
  // so the anti-aliased halo of a dropped neighbour piece does not survive
  let near = keep.slice(), fx0 = W, fx1 = -1, fy1 = -1;
  for (let i = 0; i < n; i++) if (keep[i]) { const x = i % W, y = (i / W) | 0; fx0 = Math.min(fx0, x); fx1 = Math.max(fx1, x); fy1 = Math.max(fy1, y); }
  for (let k = 0; k < 6; k++) {
    const nx = near.slice();
    for (let i = 0; i < n; i++) if (near[i]) { const x = i % W; if (x > 0) nx[i - 1] = 1; if (x < W - 1) nx[i + 1] = 1; if (i >= W) nx[i - W] = 1; if (i < n - W) nx[i + W] = 1; }
    near = nx;
  }
  // light props (e.g. the chart card) share colours with the shadow and get flooded as background;
  // inside the artwork's box and above the shadow band, pale pixels far from pure white are artwork
  let fy0 = H; for (let i = 0; i < n; i++) if (keep[i]) fy0 = Math.min(fy0, (i / W) | 0);
  let white = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (bg[i] && Math.min(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) >= 242) white[i] = 1;
  for (let k = 0; k < 3; k++) {
    const nx = white.slice();
    for (let i = 0; i < n; i++) if (white[i]) { const x = i % W; if (x > 0) nx[i - 1] = 1; if (x < W - 1) nx[i + 1] = 1; if (i >= W) nx[i - W] = 1; if (i < n - W) nx[i + W] = 1; }
    white = nx;
  }
  for (let i = 0; i < n; i++) {
    const x = i % W, y = (i / W) | 0;
    if (bg[i] && !white[i] && x >= fx0 && x <= fx1 && y >= fy0 && y < fy1 - 25) keep[i] = 1;
  }
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (keep[i]) { d[o + 3] = 255; continue; }
    { const x = i % W, y = (i / W) | 0; if (!near[i] && !(y > fy1 - 30 && x >= fx0 && x <= fx1)) { d[o + 3] = 0; continue; } }
    if (!bg[i]) { d[o + 3] = 0; continue; }
    // soft shadow: un-blend the pixel from white
    const mn = Math.min(d[o], d[o + 1], d[o + 2]); let a = (255 - mn) / 255;
    if (a < 0.05) { d[o + 3] = 0; continue; }
    for (let c = 0; c < 3; c++) d[o + c] = Math.max(0, Math.min(255, Math.round((d[o + c] - 255 * (1 - a)) / a)));
    d[o + 3] = Math.round(a * 255);
  }
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let i = 0; i < n; i++) if (d[i * 4 + 3] > 8) { const x = i % W, y = (i / W) | 0; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { img, box: { x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
}

(async () => {
  const sheet = await Jimp.read(sheetPath);
  const cells = poses.map((pose) => cutCell(sheet, pose));
  const maxDim = Math.max(...cells.map((c) => Math.max(c.box.w, c.box.h)));
  const scale = (SIZE - 2 * PAD) / maxDim;
  const report = [];
  for (const [i, pose] of poses.entries()) {
    const { img, box } = cells[i];
    const part = img.clone().crop(box.x0, box.y0, box.w, box.h);
    await part.writeAsync(path.join(srcDir, `malcha-${pose}.png`));
    const w = Math.round(box.w * scale), h = Math.round(box.h * scale);
    const out = new Jimp(SIZE, SIZE, 0x00000000);
    out.composite(part.clone().resize(w, h, Jimp.RESIZE_BICUBIC), Math.round((SIZE - w) / 2), Math.round((SIZE - h) / 2));
    await out.writeAsync(path.join(outDir, `mascot-${pose}.png`));
    report.push({ pose, box, out: [w, h] });
  }
  console.log(JSON.stringify({ scale: +scale.toFixed(3), report }));
})().catch((e) => { console.error(e); process.exitCode = 1; });
