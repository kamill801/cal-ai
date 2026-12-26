const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const Jimp = require("jimp-compact");

const root = path.resolve(__dirname, "../assets/characters");
const ids = ["square", "round", "cloud", "bean"];

async function eyePositions() {
  const source = await fs.readFile(path.resolve(__dirname, "../src/characters/eyes.ts"), "utf8");
  const literal = source.slice(source.indexOf("export const eyes = ") + "export const eyes = ".length, source.lastIndexOf(" as const"));
  return JSON.parse(literal.replace(/(\w+):/g, '"$1":'));
}

for (const id of ids) {
  test(`${id} is a transparent, eyeless body that its two eyes fit on`, async () => {
    const file = path.join(root, `${id}.png`);
    const image = await Jimp.read(file);
    assert.equal(image.bitmap.width, 512);
    assert.equal(image.bitmap.height, 512);
    assert.ok((await fs.stat(file)).size < 200 * 1024, "Do not bundle unoptimized masters");
    let solid = 0, clear = 0, darkest = 255;
    image.scan(0, 0, 512, 512, (x, y, index) => {
      const [, green, , alpha] = image.bitmap.data.subarray(index, index + 4);
      if (alpha > 240) { solid += 1; darkest = Math.min(darkest, green); }
      if (alpha === 0) clear += 1;
      if (x < 12 || y < 12 || x >= 500 || y >= 500) assert.ok(alpha <= 8, "Keep room for the edges");
    });
    assert.ok(solid > 100000 && clear > 70000);
    assert.ok(darkest > 120, "The eyes painted on the original must be gone");
    const eyes = (await eyePositions())[id];
    assert.equal(eyes.length, 2);
    assert.ok(eyes[0].x < eyes[1].x);
    for (const eye of eyes) {
      // Every edge of the eye, also when it looks aside, stays on the body.
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const x = Math.round((eye.x + dx * (eye.rx + 0.06)) * 512), y = Math.round((eye.y + dy * (eye.ry + 0.045)) * 512);
        assert.ok(image.bitmap.data[(y * 512 + x) * 4 + 3] > 240, `${id} eye leaves the body`);
      }
      assert.ok(Math.hypot((eye.shineX - eye.x) / eye.rx, (eye.shineY - eye.y) / eye.ry) < 1, "The highlight sits inside the eye");
    }
  });
}

test("the four characters are different pictures", async () => {
  const hashes = await Promise.all(ids.map(async (id) => createHash("sha256").update(await fs.readFile(path.join(root, `${id}.png`))).digest("hex")));
  assert.equal(new Set(hashes).size, ids.length);
});
