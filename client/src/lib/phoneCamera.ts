/**
 * The cameras on the phone's network, as the Android app's server screen gives
 * them (android/.../CameraServerActivity.java). The same interface as in the
 * Windows program, so lib/cameraHost.ts works with both.
 */
import type { DesktopCamera, LocalPicture } from "./localCamera";

interface PhoneBridge {
  /** JSON: { token, cameras } */
  pass(): string;
  find(call: number, deviceId: string): void;
  open(call: number, deviceId: string, channel: string, hd: boolean): void;
  close(id: number): void;
}

declare global {
  interface Window {
    madrasahPhone?: PhoneBridge;
    madrasahPhoneAnswer?: (call: number, answer: unknown) => void;
    madrasahPhonePicture?: (id: number, key: boolean, time: number, base64: string) => void;
    madrasahPhoneEnded?: (id: number) => void;
  }
}

export function phoneCamera(): { camera: DesktopCamera; pass: { token: string; cameras: string[] } } | null {
  const phone = window.madrasahPhone;
  if (!phone) return null;
  const calls = new Map<number, (answer: unknown) => void>();
  const listeners = new Set<(id: number, message: LocalPicture | { ended: true }) => void>();
  let last = 0;
  const ask = <T>(start: (call: number) => void) =>
    new Promise<T>((resolve) => {
      calls.set(++last, resolve as (answer: unknown) => void);
      start(last);
    });
  window.madrasahPhoneAnswer = (call, answer) => {
    calls.get(call)?.(answer);
    calls.delete(call);
  };
  window.madrasahPhonePicture = (id, key, time, base64) => {
    const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    listeners.forEach((listener) => listener(id, { key, time, data }));
  };
  window.madrasahPhoneEnded = (id) => listeners.forEach((listener) => listener(id, { ended: true }));
  return {
    pass: JSON.parse(phone.pass()) as { token: string; cameras: string[] },
    camera: {
      find: (deviceId) => ask((call) => phone.find(call, deviceId)),
      saveCode: async () => false, // given on the app's own camera screen
      open: ({ deviceId, channel, quality }) => ask((call) => phone.open(call, deviceId, channel, quality === "hd")),
      close: async (id) => phone.close(id),
      onData: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
}
