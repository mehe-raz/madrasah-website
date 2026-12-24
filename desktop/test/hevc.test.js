const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { hevcPicture } = require("./hevcPicture");

test("hevc.js still reads one key picture after another", async () => {
  const wasm = path.join(__dirname, "../node_modules/@hevcjs/core/dist/wasm");
  // The hidden window loads this file with a script tag, so not require().
  Object.assign(globalThis, { require, __dirname: wasm, __filename: path.join(wasm, "hevc-decode.js") });
  vm.runInThisContext(fs.readFileSync(globalThis.__filename, "utf8"));
  const { HEVCDecoder } = await import("@hevcjs/core/decoder");
  const decoder = await HEVCDecoder.create({ wasmBinaryUrl: path.join(wasm, "hevc-decode.wasm") });
  for (const grey of [40, 200]) {
    const nals = hevcPicture(new Uint8ClampedArray(320 * 192 * 4).fill(grey), 320, 192);
    decoder.feed(Buffer.concat(nals.flatMap((n) => [Buffer.from([0, 0, 0, 1]), n])));
    const [picture, ...more] = [...decoder.drain(), ...decoder.flush()];
    assert.equal(more.length, 0);
    assert.deepEqual([picture.width, picture.height, picture.chromaWidth], [320, 192, 160]);
    assert.ok(picture.y.every((v) => v === Math.round(16 + 0.8588 * grey)));
  }
  decoder.destroy();
});
