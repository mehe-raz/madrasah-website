/**
 * Sounds of the alarms (docs/CAMERA_GUIDE.md): recordings made ready for the
 * server and the cameras, and the Windows program that rings on its own.
 */
import { api } from "./api";
import type { CameraAlarm } from "../types";

export const READY_SOUNDS = ["bell", "chime", "beep"] as const;
export const MAX_SECONDS = 20;
const RATE = 16000; // server/src/lib/alarmTones.js accepts no other

export interface DesktopAlarms {
  status: () => Promise<{ on: boolean; rang: Record<string, { at: string; failed: boolean; why?: string }> } | null>;
  setOn: (on: boolean) => Promise<void>;
  /** Returns the sounds that are not on this computer yet. */
  setPlan: (plan: { alarms: CameraAlarm[]; holidays: string[] }) => Promise<string[] | null>;
  saveSound: (key: string, bytes: Uint8Array) => Promise<boolean>;
  stop: () => Promise<void>;
  /** Now, through the camera's loudspeaker: "" or why not (cameras.talkErrors). From 1.2.5. */
  say?: (request: { deviceId: string; channel: number; sound: string; seconds: number }) => Promise<string | null>;
}

/** Undefined in a browser, on a phone and in the Windows program before 1.2.4. */
export const desktopAlarms = (): DesktopAlarms | undefined => window.madrasahDesktop?.alarms;

/** Gives the Windows program the timetable and the sounds it lacks. */
export async function syncDesktopAlarms(): Promise<void> {
  const desktop = desktopAlarms();
  if (!desktop) return;
  const missing = await desktop.setPlan(await api.cameras.alarmPlan());
  for (const key of missing ?? []) {
    await desktop.saveSound(key, new Uint8Array(await api.cameras.alarmSoundFile(key)));
  }
}

function toWav(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM, one channel
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  // As loud as it goes: people often speak softly into a microphone.
  const loudest = samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const gain = loudest > 0.01 ? 0.95 / loudest : 1;
  samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v * gain)) * 32767, true));
  return bytes;
}

/** Reads any sound file or recording. Throws if it is no sound. */
export async function readSound(file: Blob): Promise<AudioBuffer> {
  // The decoder also brings it to our rate, so a long file needs less memory.
  return new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer());
}

/** At most 20 seconds of it, from this second on, as WAV. */
export function cutSound(sound: AudioBuffer, from = 0): Uint8Array {
  const start = Math.round(from * RATE);
  const length = Math.min(sound.length - start, MAX_SECONDS * RATE);
  const out = new Float32Array(length);
  for (let c = 0; c < sound.numberOfChannels; c++) {
    const channel = sound.getChannelData(c);
    for (let i = 0; i < length; i++) out[i] += channel[start + i] / sound.numberOfChannels;
  }
  // Cut in the middle: fades away instead of breaking off.
  const fade = start + length < sound.length ? RATE / 2 : 0;
  for (let i = 0; i < fade; i++) out[length - 1 - i] *= i / fade;
  return toWav(out);
}

export function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
