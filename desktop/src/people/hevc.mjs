/**
 * Reads H.265 on computers whose graphics card cannot. That is slow work, so only
 * key pictures are read (a camera sends one every few seconds), one at a time.
 * "hevc" is hevc.js (MIT), see engine.js.
 */
const at = (name) => new URL(`./hevc/${name}`, import.meta.url).href;

let ready = null;
function load() {
  ready ??= (async () => {
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = at("hevc-decode.js");
      script.onload = resolve;
      script.onerror = () => reject(new Error("hevc-decode.js"));
      document.head.append(script);
    });
    return (await import("./hevc/decoder-entry.js")).HEVCDecoder;
  })();
  return ready;
}

/** Some cameras use all 256 brightnesses, others 16 to 235; taking one for the other burns out bright faces. */
function usesAll(y) {
  let outside = 0;
  let seen = 0;
  for (let i = 0; i < y.length; i += 101, seen++) if (y[i] < 14 || y[i] > 238) outside++;
  return outside > seen / 200;
}

function toFrame({ y, cb, cr, width, height, chromaWidth, chromaHeight, bitDepth }) {
  if (chromaWidth !== (width + 1) >> 1 || chromaHeight !== (height + 1) >> 1) throw new Error("only 4:2:0");
  const data = new Uint8Array(y.length + cb.length + cr.length);
  let to = 0;
  for (const plane of [y, cb, cr]) {
    data.set(bitDepth > 8 ? plane.map((v) => v >> (bitDepth - 8)) : plane, to);
    to += plane.length;
  }
  const colorSpace = { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: usesAll(data.subarray(0, y.length)) };
  return new VideoFrame(data, { format: "I420", codedWidth: width, codedHeight: height, timestamp: 0, colorSpace });
}

/** read(a whole key picture) gives a VideoFrame, or throws if the picture is damaged. */
export async function createHevcReader() {
  const HEVCDecoder = await load();
  const create = () => HEVCDecoder.create({ wasmBinaryUrl: at("hevc-decode.wasm") });
  let decoder = await create();
  return {
    async read(data) {
      decoder ??= await create();
      try {
        decoder.feed(data);
        const pictures = [...decoder.drain(), ...decoder.flush()];
        if (!pictures.length) throw new Error("no picture");
        return toFrame(pictures.at(-1));
      } catch (err) {
        this.close(); // what is left in it would spoil the next one
        throw err;
      }
    },
    close() {
      decoder?.destroy();
      decoder = null;
    },
  };
}
