import test from "node:test";
import assert from "node:assert/strict";
import { parcelReader, toParcels } from "../../src/lib/pictureParcels.ts";

test("pictures of any size arrive as they were sent", () => {
  const sent = [0, 1, 15_999, 16_000, 16_001, 250_000].map((size, i) => ({
    key: i % 2 === 0,
    time: 4_294_967_295 * i,
    data: Uint8Array.from({ length: size }, (_, n) => (n * 7 + i) & 255),
  }));
  const got: typeof sent = [];
  const read = parcelReader((picture) => got.push(picture as (typeof sent)[number]));
  for (const picture of sent) for (const parcel of toParcels(picture)) read(parcel.buffer);
  assert.deepEqual(got, sent);
});

test("a picture that was broken off does not spoil the next", () => {
  const got: number[] = [];
  const read = parcelReader((picture) => got.push(picture.data.length));
  read(toParcels({ key: true, time: 1, data: new Uint8Array(40_000) })[0].buffer);
  read(new ArrayBuffer(0));
  for (const parcel of toParcels({ key: true, time: 2, data: new Uint8Array(20_000) })) read(parcel.buffer);
  assert.deepEqual(got, [20_000]);
});
