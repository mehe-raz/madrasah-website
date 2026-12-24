/**
 * Watching a camera from anywhere through the institution's own computer or phone
 * (docs/CAMERA_GUIDE.md): the video comes straight from that device, without Imou
 * and without our server, which only introduces the two (server/src/lib/cameraHosts.js).
 */
import { api } from "./api";
import type { LocalPicture, PictureSource } from "./localCamera";
import { parcelReader } from "./pictureParcels";

const FIND_ADDRESS_MS = 2500;
const CONNECT_MS = 15_000;
const SILENT_MS = 6000; // the device went off without a word

export const canWatchOwn = () => "RTCPeerConnection" in window && "VideoDecoder" in window;

/** Waits until this device knows how it can be reached (or long enough). */
export function addressesFound(peer: RTCPeerConnection): Promise<void> {
  return new Promise((resolve) => {
    if (peer.iceGatheringState === "complete") return resolve();
    const timer = window.setTimeout(resolve, FIND_ADDRESS_MS);
    peer.addEventListener("icegatheringstatechange", () => {
      if (peer.iceGatheringState !== "complete") return;
      window.clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * open() fails with NO_HOST (no device serves), NO_PATH (the two networks let no
 * direct connection through) or what the camera itself said to the device.
 */
export function ownServerCamera(cameraId: number): PictureSource {
  let listener: (id: number, message: LocalPicture | { ended: true }) => void = () => {};
  const peers = new Map<number, RTCPeerConnection>();
  let last = 0;
  const close = (id: number) => {
    peers.get(id)?.close();
    peers.delete(id);
  };

  const open: PictureSource["open"] = async ({ quality }) => {
    const id = ++last;
    const { ready, ice } = await api.cameras.ownReady(cameraId);
    if (!ready) return { error: "NO_HOST" };
    const mine = new RTCPeerConnection({ iceServers: ice });
    peers.set(id, mine);
    const channel = mine.createDataChannel("video");
    channel.binaryType = "arraybuffer";
    const fail = (error: string) => {
      close(id);
      return { error };
    };

    const first = new Promise<string>((resolve) => {
      const read = parcelReader((picture) => listener(id, picture));
      channel.onmessage = ({ data }) => (typeof data === "string" ? resolve(data) : read(data as ArrayBuffer));
      const lost = () => {
        resolve("");
        listener(id, { ended: true });
      };
      channel.onclose = lost;
      mine.onconnectionstatechange = () => {
        if (mine.connectionState === "failed") lost();
        if (mine.connectionState === "disconnected") window.setTimeout(() => mine.connectionState !== "connected" && lost(), SILENT_MS);
      };
    });

    await mine.setLocalDescription(await mine.createOffer());
    await addressesFound(mine);
    if (mine.signalingState === "closed") return { error: "CLOSED" };
    const result = await api.cameras.watchOwn(cameraId, { offer: mine.localDescription!.sdp, quality });
    if (!result.answer) return fail(result.error || "NO_HOST");
    await mine.setRemoteDescription({ type: "answer", sdp: result.answer });

    const said = await Promise.race([first, new Promise<string>((resolve) => window.setTimeout(() => resolve(""), CONNECT_MS))]);
    if (!said) return fail("NO_PATH");
    const { codec, error } = JSON.parse(said) as { codec?: string; error?: string };
    return codec ? { id, codec } : fail(error || "NO_ANSWER");
  };

  return {
    open,
    close: async (id) => close(id),
    onData: (next) => {
      listener = next;
      return () => {
        listener = () => {};
        [...peers.keys()].forEach(close); // also when it was left while still connecting
      };
    },
  };
}
