// Turns the approved four-character sheet (ChatGPT image, 2026-12-27) into app artwork:
// one 512px transparent body per character with the eyes painted out, plus the eye positions,
// so the app can draw the eyes itself and make them blink and look around.
// Run: node scripts/export-characters.cjs   (then export-brand-icons.cjs for the launcher sizes)

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const Jimp = require("jimp-compact");

const appRoot = path.resolve(__dirname, "..");
const outDir = path.join(appRoot, "assets/characters");
const brandSource = path.join(appRoot, "assets/brand/source");
const CELL = 627, SIZE = 512;
/** Every body gets the same visual area and stands on the same line. */
const AREA_SIDE = 404, BASELINE = 452;
const CELLS = { square: [CELL, CELL], round: [0, 0], cloud: [CELL, 0], bean: [0, CELL] };
const EYE = [0x26, 0x24, 0x1f];
const SHADOW = { color: [84, 110, 52], strength: 0.42 };

const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const smooth = (low, high, value) => { const t = clamp((value - low) / (high - low)); return t * t * (3 - 2 * t); };

function readCell(sheet, [x0, y0]) {
  const n = CELL * CELL, rgb = new Float32Array(n * 3), body = new Uint8Array(n), dark = new Uint8Array(n);
  for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
    const i = y * CELL + x, o = ((y + y0) * sheet.bitmap.width + x + x0) * 4;
    const [r, g, b] = [0, 1, 2].map((c) => (rgb[i * 3 + c] = sheet.bitmap.data[o + c]));
    // The contact shadow is green too, but much darker for the little colour it has.
    body[i] = g - b > 25 && (g - b) / Math.max(1, 254 - g) > 0.9 ? 1 : 0;
    dark[i] = Math.max(r, g, b) < 110 ? 1 : 0;
  }
  return { rgb, body, dark };
}

/** Connected groups of set pixels, largest first. */
function groups(mask) {
  const seen = new Uint8Array(mask.length), found = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const members = [], queue = [start]; seen[start] = 1;
    while (queue.length) {
      const i = queue.pop(), x = i % CELL; members.push(i);
      for (const j of [x ? i - 1 : -1, x < CELL - 1 ? i + 1 : -1, i - CELL, i + CELL]) if (j >= 0 && j < mask.length && mask[j] && !seen[j]) { seen[j] = 1; queue.push(j); }
    }
    found.push(members);
  }
  return found.sort((a, b) => b.length - a.length);
}

function fillHoles(members) {
  const solid = new Uint8Array(CELL * CELL).fill(1), outside = [0];
  for (const i of members) solid[i] = 2;
  solid[0] = 0;
  while (outside.length) {
    const i = outside.pop(), x = i % CELL;
    for (const j of [x ? i - 1 : -1, x < CELL - 1 ? i + 1 : -1, i - CELL, i + CELL]) if (j >= 0 && j < solid.length && solid[j] === 1) { solid[j] = 0; outside.push(j); }
  }
  return solid.map((value) => (value ? 1 : 0));
}

/** The ellipse with the same centre and spread as these pixels. */
function ellipse(members) {
  let cx = 0, cy = 0, xx = 0, yy = 0, xy = 0;
  for (const i of members) { cx += i % CELL; cy += Math.floor(i / CELL); }
  cx /= members.length; cy /= members.length;
  for (const i of members) { const dx = i % CELL - cx, dy = Math.floor(i / CELL) - cy; xx += dx * dx; yy += dy * dy; xy += dx * dy; }
  xx /= members.length; yy /= members.length; xy /= members.length;
  const middle = (xx + yy) / 2, spread = Math.hypot((xx - yy) / 2, xy);
  return { cx, cy, ry: 2 * Math.sqrt(middle + spread), rx: 2 * Math.sqrt(middle - spread), tilt: Math.atan2(-xy, (yy - xx) / 2 + spread) };
}

function findEyes({ rgb, dark }) {
  return groups(dark).filter((members) => members.length > 600 && members.length < 9000).slice(0, 2).map((members) => {
    const filled = fillHoles(members), all = [], shine = [], isDark = new Set(members);
    for (let i = 0; i < filled.length; i++) if (filled[i]) { all.push(i); if (!isDark.has(i) && rgb[i * 3 + 2] > 170) shine.push(i); }
    assert.ok(shine.length > 20, "Each eye needs its highlight");
    const dot = ellipse(shine);
    return { ...ellipse(all), shine: { cx: dot.cx, cy: dot.cy, r: (dot.rx + dot.ry) / 2 + 0.6 } };
  }).sort((a, b) => a.cx - b.cx);
}

/** Paints the eyes out by spreading the surrounding skin over them. */
function paintOut({ rgb }, eyes) {
  for (const eye of eyes) {
    const R = Math.ceil(eye.ry + 22), x0 = Math.round(eye.cx) - R, y0 = Math.round(eye.cy) - R, W = 2 * R + 1, hole = [];
    for (let y = 1; y < W - 1; y++) for (let x = 1; x < W - 1; x++) {
      const dx = x + x0 - eye.cx, dy = y + y0 - eye.cy, u = dx * Math.cos(eye.tilt) + dy * Math.sin(eye.tilt), v = -dx * Math.sin(eye.tilt) + dy * Math.cos(eye.tilt);
      if ((u / (eye.rx + 16)) ** 2 + (v / (eye.ry + 16)) ** 2 <= 1) hole.push((y + y0) * CELL + x + x0);
    }
    for (let c = 0; c < 3; c++) {
      for (const i of hole) rgb[i * 3 + c] = [212, 243, 168][c];
      for (let pass = 0; pass < 2500; pass++) for (const i of hole) {
        const mean = (rgb[(i - 1) * 3 + c] + rgb[(i + 1) * 3 + c] + rgb[(i - CELL) * 3 + c] + rgb[(i + CELL) * 3 + c]) / 4;
        rgb[i * 3 + c] += 1.85 * (mean - rgb[i * 3 + c]);
      }
    }
  }
}

function blur(values, radius) {
  const reach = Math.ceil(radius * 3);
  let from = values;
  for (const step of [1, CELL]) {
    const to = new Float32Array(from.length);
    for (let i = 0; i < from.length; i++) { let sum = 0, weight = 0; for (let k = -reach; k <= reach; k++) { const j = i + k * step; if (j < 0 || j >= from.length) continue; const w = Math.exp(-(k * k) / (2 * radius * radius)); sum += from[j] * w; weight += w; } to[i] = sum / weight; }
    from = to;
  }
  return from;
}

/** A soft-edged cut-out whose edge pixels keep the body colour, so no white rim shows on other backgrounds. */
function cutOut({ rgb }, mask) {
  // A wide blur turns the stepped mask into a slope that crosses 0.5 on a smooth outline, about 0.08 per pixel.
  const slope = blur(Float32Array.from(mask), 5);
  let known = slope.map((value) => (value > 0.72 ? 1 : 0));
  for (let pass = 0; pass < 9; pass++) {
    const next = known.slice();
    for (let i = CELL + 1; i < known.length - CELL - 1; i++) {
      if (known[i]) continue;
      const near = [-1, 1, -CELL, CELL, -CELL - 1, -CELL + 1, CELL - 1, CELL + 1].filter((d) => known[i + d]);
      if (!near.length) continue;
      for (let c = 0; c < 3; c++) rgb[i * 3 + c] = near.reduce((sum, d) => sum + rgb[(i + d) * 3 + c], 0) / near.length;
      next[i] = 1;
    }
    known = next;
  }
  const image = new Jimp(CELL, CELL, 0);
  for (let i = 0; i < mask.length; i++) {
    const alpha = known[i] ? smooth(0.51, 0.62, slope[i]) : 0;
    for (let c = 0; c < 3; c++) image.bitmap.data[i * 4 + c] = Math.round(clamp(rgb[i * 3 + c], 0, 255));
    image.bitmap.data[i * 4 + 3] = Math.round(alpha * 255);
  }
  return image;
}

/** Bilinear sample with premultiplied alpha. */
function sample(image, x, y) {
  const { width, height, data } = image.bitmap, x0 = Math.floor(x), y0 = Math.floor(y), out = [0, 0, 0, 0];
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const px = x0 + dx, py = y0 + dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const w = (dx ? x - x0 : 1 - x + x0) * (dy ? y - y0 : 1 - y + y0), o = (py * width + px) * 4, a = (data[o + 3] / 255) * w;
    for (let c = 0; c < 3; c++) out[c] += data[o + c] * a;
    out[3] += a;
  }
  return out;
}

/** Draws one finished character: optional ground shadow, body, eyes. `box` is where its 512px canvas goes. */
function compose({ size, background, body, eyes, box, shadow }) {
  const image = new Jimp(size, size, 0), k = box.size / SIZE, STEP = 3;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let sum = [0, 0, 0, 0];
    for (let s = 0; s < STEP * STEP; s++) {
      const u = (x + (s % STEP + 0.5) / STEP - box.x) / k, v = (y + (Math.floor(s / STEP) + 0.5) / STEP - box.y) / k;
      let color = background ? background(x / size, y / size) : [0, 0, 0], alpha = background ? 1 : 0;
      const over = (rgb, a) => { const total = a + alpha * (1 - a); if (total) color = color.map((old, c) => (rgb[c] * a + old * alpha * (1 - a)) / total); alpha = total; };
      if (shadow) { const d = Math.hypot((u - SIZE / 2) / 232, (v - BASELINE + 4) / 34); over(shadow.color, shadow.strength * smooth(1, 0, d)); }
      const [r, g, b, a] = sample(body, u - 0.5, v - 0.5);
      // Enlarged artwork gets its crisp edge back.
      if (a > 0) over([r / a, g / a, b / a], k > 1 ? smooth(0.25, 0.75, a) : a);
      for (const eye of eyes) {
        const dx = u - eye.x * SIZE, dy = v - eye.y * SIZE, c = Math.cos(eye.tilt), n = Math.sin(eye.tilt);
        if (((dx * c + dy * n) / (eye.rx * SIZE)) ** 2 + ((-dx * n + dy * c) / (eye.ry * SIZE)) ** 2 <= 1) over(EYE, 1);
        if (Math.hypot(u - eye.shineX * SIZE, v - eye.shineY * SIZE) <= eye.shineR * SIZE) over([250, 250, 250], 1);
      }
      sum = [sum[0] + color[0] * alpha, sum[1] + color[1] * alpha, sum[2] + color[2] * alpha, sum[3] + alpha];
    }
    const o = (y * size + x) * 4;
    for (let c = 0; c < 3; c++) image.bitmap.data[o + c] = sum[3] ? Math.round(sum[c] / sum[3]) : 0;
    image.bitmap.data[o + 3] = Math.round((sum[3] / (STEP * STEP)) * 255);
  }
  return image;
}

async function main() {
  const sheet = await Jimp.read(path.join(outDir, "source/chatgpt-sheet-20261227.png"));
  assert.equal(sheet.bitmap.width, CELL * 2);
  const art = {}, bodies = {};
  for (const [id, origin] of Object.entries(CELLS)) {
    const cell = readCell(sheet, origin), eyes = findEyes(cell);
    assert.equal(eyes.length, 2, `${id} needs two eyes`);
    const solid = fillHoles(groups(cell.body)[0]);
    let left = CELL, right = 0, top = CELL, bottom = 0;
    solid.forEach((on, i) => { if (on) { const x = i % CELL, y = Math.floor(i / CELL); left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1); } });
    paintOut(cell, eyes);
    const cut = cutOut(cell, solid), scale = AREA_SIDE / Math.sqrt((right - left) * (bottom - top));
    const toX = (x) => (x - (left + right) / 2) * scale + SIZE / 2, toY = (y) => (y - bottom) * scale + BASELINE;
    const body = new Jimp(SIZE, SIZE, 0);
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const [r, g, b, a] = sample(cut, (x + 0.5 - SIZE / 2) / scale + (left + right) / 2 - 0.5, (y + 0.5 - BASELINE) / scale + bottom - 0.5), o = (y * SIZE + x) * 4;
      if (a > 0) [r, g, b].forEach((value, c) => { body.bitmap.data[o + c] = Math.round(value / a); });
      body.bitmap.data[o + 3] = Math.round(a * 255);
    }
    bodies[id] = body;
    const round = (value) => Math.round(value * 1e4) / 1e4;
    art[id] = eyes.map((eye) => ({ x: round(toX(eye.cx + 0.5) / SIZE), y: round(toY(eye.cy + 0.5) / SIZE), rx: round((eye.rx * scale) / SIZE), ry: round((eye.ry * scale) / SIZE), tilt: round(eye.tilt),
      shineX: round(toX(eye.shine.cx + 0.5) / SIZE), shineY: round(toY(eye.shine.cy + 0.5) / SIZE), shineR: round((eye.shine.r * scale) / SIZE) }));
    await body.writeAsync(path.join(outDir, `${id}.png`));
  }
  // The same soft ground shadow for all four, separate so it stays down when a character hops.
  const nothing = new Jimp(SIZE, SIZE, 0);
  await compose({ size: SIZE, body: nothing, eyes: [], box: { x: 0, y: 0, size: SIZE }, shadow: SHADOW }).writeAsync(path.join(outDir, "shadow.png"));
  await fs.writeFile(path.join(appRoot, "src/characters/eyes.ts"), `// Written by scripts/export-characters.cjs. Positions and radii are fractions of the square artwork; tilt is in radians.
export interface EyeArt {
  readonly x: number; readonly y: number; readonly rx: number; readonly ry: number; readonly tilt: number;
  readonly shineX: number; readonly shineY: number; readonly shineR: number;
}

export const eyes = ${JSON.stringify(art, null, 2).replace(/"(\w+)":/g, "$1:")} as const satisfies Record<string, readonly [EyeArt, EyeArt]>;
`);
  // Launcher masters: the square on the app's button green. export-brand-icons.cjs makes the sizes.
  const top = [0xb4, 0xe5, 0x73], bottom = [0x8c, 0xcb, 0x43], ICON = 1024;
  const square = { size: ICON, body: bodies.square, eyes: art.square };
  await compose({ ...square, background: (_, y) => top.map((value, c) => value + (bottom[c] - value) * y), box: { x: 0, y: -8, size: ICON }, shadow: { color: [62, 104, 24], strength: 0.42 } })
    .writeAsync(path.join(brandSource, "icon-master.png"));
  await compose({ ...square, box: { x: 0, y: 0, size: ICON } }).writeAsync(path.join(brandSource, "foreground-master.png"));
  return { art, bodies };
}

main().then(() => console.log("Exported four characters, their eye positions and the launcher masters."), (error) => { console.error(error); process.exitCode = 1; });
