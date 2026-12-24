/**
 * Camera pictures cut into parcels small enough for every browser's WebRTC, and
 * put together again (lib/cameraHost.ts sends, lib/ownServer.ts receives).
 * A parcel: 1 byte (1 = first, 2 = last, 4 = whole picture), in the first one
 * 8 bytes with the time, then a piece of the picture.
 */
interface Picture {
  key: boolean;
  time: number;
  data: Uint8Array;
}

const PIECE = 16_000;

export function toParcels({ key, time, data }: Picture): Uint8Array<ArrayBuffer>[] {
  const parcels: Uint8Array<ArrayBuffer>[] = [];
  for (let at = 0; at === 0 || at < data.length; at += PIECE) {
    const first = at === 0;
    const piece = data.subarray(at, at + PIECE);
    const parcel = new Uint8Array((first ? 9 : 1) + piece.length);
    parcel[0] = (first ? 1 : 0) | (at + PIECE >= data.length ? 2 : 0) | (key ? 4 : 0);
    if (first) new DataView(parcel.buffer).setFloat64(1, time);
    parcel.set(piece, first ? 9 : 1);
    parcels.push(parcel);
  }
  return parcels;
}

export function parcelReader(onPicture: (picture: Picture) => void): (parcel: ArrayBuffer) => void {
  let pieces: Uint8Array[] = [];
  let time = 0;
  return (parcel) => {
    if (parcel.byteLength < 1) return;
    const kind = new Uint8Array(parcel)[0];
    if (kind & 1) {
      if (parcel.byteLength < 9) return;
      pieces = [];
      time = new DataView(parcel).getFloat64(1);
    }
    pieces.push(new Uint8Array(parcel, kind & 1 ? 9 : 1));
    if (!(kind & 2)) return;
    const data = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const piece of pieces) {
      data.set(piece, at);
      at += piece.length;
    }
    pieces = [];
    onPicture({ key: (kind & 4) !== 0, time, data });
  };
}
