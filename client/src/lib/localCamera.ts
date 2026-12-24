/**
 * Watching a camera that is on the same network as this device, without the
 * internet and without Imou's data limit (docs/CAMERA_GUIDE.md). A web page
 * cannot talk to a camera, so this exists only inside our own programs:
 *   Windows (desktop/): the program sends the pictures to this page.
 *   Android (android/): the app has its own camera screen; we open it.
 */
import type { CameraQuality } from "../types";

export interface LocalPicture {
  key: boolean;
  time: number;
  data: Uint8Array;
}

type LocalMessage = LocalPicture | { ended: true };

/** Where pictures come from: this network, or the institution's own camera server (lib/ownServer.ts). */
export interface PictureSource {
  open: (request: { deviceId: string; channel: string; quality: CameraQuality }) => Promise<{ id: number; codec: string } | { error: string } | null>;
  close: (id: number) => Promise<void>;
  onData: (listener: (id: number, message: LocalMessage) => void) => () => void;
}

export interface DesktopCamera extends PictureSource {
  find: (deviceId: string) => Promise<{ here: boolean; ready: boolean; saved?: boolean } | null>;
  saveCode: (deviceId: string, code: string) => Promise<boolean>;
  /** Uses the saved code once more after the camera refused it. From 1.2.2. */
  retryCode?: (deviceId: string) => Promise<boolean>;
}

/** Undefined in a browser, on a phone and in the Windows program before 1.1. */
export const desktopCamera = (): DesktopCamera | undefined => window.madrasahDesktop?.camera;

// The Android app (from 1.1) opens the site with ?app=<its own name>.
const APP_KEY = "madrasah-android-app";

/** Call once when the site starts, before the address changes. */
export function rememberAndroidApp(): void {
  const app = new URLSearchParams(window.location.search).get("app");
  if (app && /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(app)) sessionStorage.setItem(APP_KEY, app);
}

/** The Android app this page is open in, or "". */
export const androidApp = () => (/Android/.test(navigator.userAgent) && sessionStorage.getItem(APP_KEY)) || "";

export const hasAndroidCamera = () => !!androidApp();

/**
 * Opens the app's camera screen. If the camera is not on this network, the app
 * comes back to /cameras?watch=<id>, which plays it through Imou.
 */
export function openAndroidCamera(camera: { id: number; deviceId: string; channel: string; name: string; quality: CameraQuality; token: string }): void {
  const query = new URLSearchParams({ ...camera, id: String(camera.id) }).toString();
  window.location.href = `intent://camera?${query}#Intent;scheme=madrasahcamera;package=${androidApp()};end`;
}

/** Opens the screen that makes this phone the camera server (from app 1.4). */
export function openAndroidServer(token: string, cameras: string[]): void {
  const query = new URLSearchParams({ token, cameras: cameras.join() }).toString();
  const older = encodeURIComponent(`${window.location.origin}/cameras?oldserver=1`);
  window.location.href = `intent://server?${query}#Intent;scheme=madrasahserver;package=${androidApp()};S.browser_fallback_url=${older};end`;
}

let sentBack: { id: number; why: string; at: number } | null = null;
const SENT_BACK_MS = 30_000;

/**
 * The camera the app sent back to be watched through Imou. React may build the
 * page more than once before showing it, so it is not gone after one reading.
 */
export function watchRequest(): { id: number; why: string } | null {
  const url = new URL(window.location.href);
  const id = Number(url.searchParams.get("watch"));
  if (!id) return sentBack && Date.now() - sentBack.at < SENT_BACK_MS ? sentBack : null;
  sentBack = { id, why: url.searchParams.get("why") ?? "", at: Date.now() };
  url.searchParams.delete("why");
  url.searchParams.delete("watch");
  url.searchParams.delete("app");
  window.history.replaceState(window.history.state, "", url);
  return sentBack;
}
