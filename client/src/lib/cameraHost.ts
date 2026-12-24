/**
 * Makes this device the camera server of the institution (docs/CAMERA_GUIDE.md):
 * whoever watches from elsewhere gets the video straight from here. Runs in the
 * Windows program on every page, also when nobody is logged in, and on the
 * phone's own screen (pages/CameraServer.tsx).
 */
import { api } from "./api";
import { desktopCamera } from "./localCamera";
import type { DesktopCamera } from "./localCamera";
import { addressesFound } from "./ownServer";
import { toParcels } from "./pictureParcels";
import type { CameraQuality } from "../types";

const TOKEN_KEY = "madrasah-camera-host";
const OFF_KEY = "madrasah-camera-host-off";
const API = import.meta.env.VITE_API_URL || "/api";
const LOOK_AGAIN_MS = 10 * 60_000;
const RENEW_MS = 24 * 60 * 60_000;
const RETRY_MS = 15_000;
const MOST_VIEWERS = 4;
const LONGEST_MS = 30 * 60_000; // a forgotten page must not send for ever
const CONNECT_MS = 30_000;
const TOO_MUCH_WAITING = 1_500_000; // bytes: the internet is slower than the video

export interface HostPass {
  token: string;
  cameras: string[];
  at?: number;
}

export interface HostState {
  /** How many cameras this device can show; null = still looking. */
  cameras: number | null;
  viewers: number;
  problem: "" | "OFFLINE" | "EXPIRED";
}

interface Wanted {
  id: string;
  camera: string;
  channel: string;
  quality: CameraQuality;
  offer: string;
  ice: RTCIceServer[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function post<T>(path: string, body: unknown, ms: number): Promise<{ status: number; data: T | null }> {
  const res = await fetch(`${API}/camera-host/${path}`, {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ms),
  });
  return { status: res.status, data: res.ok ? ((await res.json()) as T) : null };
}

/** Returns stop() and look() (after a Safety Code was saved). */
export function serveCameras(camera: DesktopCamera, pass: HostPass, name: string, onState: (state: HostState) => void) {
  const host = crypto.randomUUID();
  let over = false;
  let ready: string[] = [];
  let looked = 0;
  let looking: Promise<void> | null = null;
  const viewers = new Set<() => void>();
  const state: HostState = { cameras: null, viewers: 0, problem: "" };
  const tell = (change: Partial<HostState>) => {
    Object.assign(state, change);
    if (!over) onState({ ...state });
  };

  const look = () =>
    (looking ??= (async () => {
      const found: string[] = [];
      for (const id of pass.cameras) {
        if (over) return;
        if ((await camera.find(id).catch(() => null))?.ready) found.push(id);
      }
      ready = found;
      looked = Date.now();
      tell({ cameras: found.length });
    })().finally(() => (looking = null)));

  const serve = async (wanted: Wanted) => {
    const answer = (result: { answer: string } | { error: string }) => post("answer", { token: pass.token, id: wanted.id, ...result }, 20_000);
    if (viewers.size >= MOST_VIEWERS) return void (await answer({ error: "BUSY" }));
    const peer = new RTCPeerConnection({ iceServers: wanted.ice });
    let id: number | null = null;
    let stopListening = () => {};
    const end = () => {
      if (!viewers.delete(end)) return;
      window.clearTimeout(timer);
      stopListening();
      if (id !== null) void camera.close(id);
      peer.close();
      tell({ viewers: viewers.size });
    };
    let timer = window.setTimeout(end, CONNECT_MS);
    viewers.add(end);
    peer.onconnectionstatechange = () => peer.connectionState === "failed" && end();
    peer.ondatachannel = ({ channel }) => {
      channel.onclose = end;
      const show = async () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(end, LONGEST_MS);
        tell({ viewers: viewers.size });
        let needKey = true;
        const early: Parameters<Parameters<DesktopCamera["onData"]>[0]>[] = [];
        const take = (message: (typeof early)[number][1]) => {
          if ("ended" in message) return end();
          if (channel.readyState !== "open") return;
          if (channel.bufferedAmount > TOO_MUCH_WAITING) needKey = true;
          if (needKey && !message.key) return;
          needKey = false;
          for (const parcel of toParcels(message)) channel.send(parcel);
        };
        stopListening = camera.onData((from, message) => {
          if (id === null) early.push([from, message]);
          else if (from === id) take(message);
        });
        const opened = await camera.open({ deviceId: wanted.camera, channel: wanted.channel, quality: wanted.quality }).catch(() => null);
        if (!opened || "error" in opened) {
          if (channel.readyState === "open") channel.send(JSON.stringify({ error: opened?.error ?? "NO_ANSWER" }));
          stopListening();
          looked = 0;
          setTimeout(end, 2000); // the message first
          return;
        }
        if (!viewers.has(end)) return void camera.close(opened.id); // left meanwhile
        channel.send(JSON.stringify({ codec: opened.codec }));
        id = opened.id;
        for (const [from, message] of early) if (from === id) take(message);
        early.length = 0;
      };
      if (channel.readyState === "open") void show().catch(end);
      else channel.onopen = () => void show().catch(end);
    };
    try {
      await peer.setRemoteDescription({ type: "offer", sdp: wanted.offer });
      await peer.setLocalDescription(await peer.createAnswer());
      await addressesFound(peer);
      await answer({ answer: peer.localDescription!.sdp });
    } catch {
      end();
      await answer({ error: "NO_ANSWER" }).catch(() => {});
    }
  };

  void (async () => {
    await look();
    while (!over) {
      if (Date.now() - looked > LOOK_AGAIN_MS) {
        if (ready.length) void look(); // viewers go on meanwhile
        else await look();
      }
      if (!ready.length) {
        await sleep(RETRY_MS);
        continue;
      }
      try {
        const { status, data } = await post<{ requests: Wanted[] }>("wait", { token: pass.token, host, name, cameras: ready }, 70_000);
        if (over) break;
        if (status === 401) {
          tell({ problem: "EXPIRED" });
          break;
        }
        if (!data) throw new Error(`HTTP ${status}`);
        tell({ problem: "" });
        for (const wanted of data.requests) void serve(wanted).catch(() => {});
      } catch {
        tell({ problem: "OFFLINE" });
        await sleep(RETRY_MS);
      }
    }
  })();

  return {
    look: () => void look(),
    stop() {
      over = true;
      for (const end of [...viewers]) end();
    },
  };
}

// ---- in the Windows program ---------------------------------------------------

let running: ReturnType<typeof serveCameras> | null = null;
let hostState: HostState | null = null;
const listeners = new Set<() => void>();

export const isHostOn = () => !localStorage.getItem(OFF_KEY);
export const readHostState = () => hostState;
export function onHostState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const show = (state: HostState | null) => {
  hostState = state;
  listeners.forEach((listener) => listener());
};

function savedPass(): HostPass | null {
  try {
    return JSON.parse(localStorage.getItem(TOKEN_KEY) ?? "null") as HostPass | null;
  } catch {
    return null;
  }
}

/** When the program starts; the pass is from an earlier login. */
export function startHost(): void {
  const camera = desktopCamera();
  const pass = savedPass();
  running?.stop();
  running = null;
  show(null);
  if (!camera || !pass || !isHostOn() || !("RTCPeerConnection" in window)) return;
  running = serveCameras(camera, pass, "computer", show);
}

/** Whenever somebody who may see the cameras is logged in: a fresh pass. `cameras`: those there are now, when known. */
export async function renewHost(cameras?: string[]): Promise<void> {
  if (!desktopCamera() || !isHostOn()) return;
  const old = savedPass();
  const same = old && (!cameras || (old.cameras.length === cameras.length && cameras.every((id) => old.cameras.includes(id))));
  if (same && Date.now() - (old.at ?? 0) < RENEW_MS && hostState?.problem !== "EXPIRED") return;
  const pass = await api.cameras.ownToken();
  localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: pass.token, cameras: pass.cameras, at: Date.now() }));
  startHost();
}

export function setHostOn(on: boolean): void {
  if (on) localStorage.removeItem(OFF_KEY);
  else localStorage.setItem(OFF_KEY, "1");
  startHost();
}

/** A Safety Code was saved: this camera may be shown from now on. */
export const hostLook = () => running?.look();
