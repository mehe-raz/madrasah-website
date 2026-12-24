/**
 * Trying a fingerprint machine with a phone (docs/MACHINE_SHOP_TEST.md). A web
 * page cannot talk to a machine; the Android app (from 1.2) has a screen for it.
 */
import { androidApp } from "./localCamera";

/** token: from POST /attendance-devices/app-pass, valid for a few minutes. */
export function openMachineScreen(token: string): void {
  // Where the phone goes when the installed app is older and has no such screen.
  const older = encodeURIComponent(`${window.location.origin}/attendance-devices?oldapp=1`);
  window.location.href = `intent://machine?token=${encodeURIComponent(token)}#Intent;scheme=madrasahmachine;package=${androidApp()};S.browser_fallback_url=${older};end`;
}

export const isOlderApp = () => new URLSearchParams(window.location.search).has("oldapp");

/** The serial number the app came back with, or "". */
export function machineSerial(): string {
  const serial = new URLSearchParams(window.location.search).get("sn") ?? "";
  return /^[A-Za-z0-9_-]{4,32}$/.test(serial) ? serial : "";
}

/** Once the machine is added. */
export function forgetMachineSerial(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("sn");
  url.searchParams.delete("app");
  window.history.replaceState(window.history.state, "", url);
}

/** The punches in the file a machine writes to a USB stick (…attlog.dat): number, time, … */
export function readAttlog(text: string): { identifier: string; punchedAt: string }[] {
  return text.split(/\r?\n/).flatMap((row) => {
    const m = /^\s*([A-Za-z0-9]{1,24})\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(\s|$)/.exec(row);
    return m ? [{ identifier: m[1], punchedAt: m[2] }] : [];
  });
}
