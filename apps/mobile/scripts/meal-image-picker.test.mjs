import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");

// Runs the real picker and preparation code with only the native modules replaced.
function loadPicker({ asset, decode = async () => undefined, byteSize = 400_000 }) {
  const saved = [];
  const native = {
    "expo-image-picker": {
      launchImageLibraryAsync: async () => ({ canceled: false, assets: [asset] }),
      requestCameraPermissionsAsync: async () => ({ granted: true }),
      launchCameraAsync: async () => ({ canceled: false, assets: [asset] })
    },
    "expo-image-manipulator": {
      SaveFormat: { JPEG: "jpeg" },
      ImageManipulator: {
        manipulate: (uri) => ({
          resize() { return this; },
          async renderAsync() {
            await decode(uri);
            return { async saveAsync(options) { saved.push({ uri, ...options }); return { uri: "file:///cache/prepared.jpg" }; } };
          }
        })
      }
    }
  };
  const modules = new Map();
  const load = (name) => {
    if (native[name]) return native[name];
    if (modules.has(name)) return modules.get(name).exports;
    const module = { exports: {} };
    modules.set(name, module);
    const source = readFileSync(new URL(`../src/media/${name.replace("./", "")}.ts`, import.meta.url), "utf8");
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const fetchFile = async () => ({ ok: true, blob: async () => ({ size: byteSize }) });
    new Function("require", "module", "exports", "fetch", code)(load, module, module.exports, fetchFile);
    return module.exports;
  };
  return { ...load("./mealImagePicker"), saved };
}

const photo = (extension, mimeType) => ({
  uri: `file:///cache/ImagePicker/photo.${extension}`,
  fileName: `IMG_0001.${extension}`,
  mimeType,
  width: 3024,
  height: 4032,
  assetId: "asset-1"
});

for (const [label, asset] of [
  ["an iPhone camera photo (HEIC)", photo("heic", "image/heic")],
  ["a HEIF photo", photo("heif", "image/heif")],
  ["a photo whose type the system does not report", photo("img", undefined)],
  ["a JPEG photo", photo("jpg", "image/jpeg")],
  ["a PNG photo", photo("png", "image/png")]
]) {
  test(`the gallery accepts ${label} and uploads it as JPEG`, async () => {
    const picker = loadPicker({ asset });
    const result = await picker.pickMealImageFromLibrary();
    assert.equal(result.status, "selected");
    assert.equal(result.image.contentType, "image/jpeg");
    assert.match(result.image.fileName, /\.jpg$/);
    assert.equal(picker.saved[0].format, "jpeg");
  });
}

test("a file the phone cannot open as a picture is reported as unsupported", async () => {
  const picker = loadPicker({ asset: photo("heic", "image/heic"), decode: async () => { throw new Error("cannot decode"); } });
  assert.deepEqual(await picker.pickMealImageFromLibrary(), { status: "unsupported_type" });
});

test("a photo that stays too big after every step is reported as too large", async () => {
  const picker = loadPicker({ asset: photo("heic", "image/heic"), byteSize: 5_000_000 });
  assert.deepEqual(await picker.pickMealImageFromLibrary(), { status: "too_large" });
});
