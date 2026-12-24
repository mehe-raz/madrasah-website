// Pictures of a camera on this network, drawn as the Windows program sends them
// (lib/localCamera.ts), or as the institution's own camera server does (lib/ownServer.ts). The browser's own decoder (WebCodecs) does the work.

import { useEffect, useRef } from "react";
import type { LocalPicture, PictureSource } from "../lib/localCamera";
import type { CameraQuality } from "../types";

interface Props {
  /** Must stay the same one while it plays. */
  from: PictureSource;
  deviceId: string;
  channel: string;
  quality: CameraQuality;
  onPlaying: () => void;
  /** WRONG_CODE, NO_ANSWER, NO_VIDEO, CLOSED, CANNOT_DECODE; lib/ownServer.ts has more */
  onFail: (code: string) => void;
}

// Behind by this many pictures: drop until the next whole one, to stay live.
const MAX_WAITING = 30;
// Connected, but no picture comes.
const PICTURE_MS = 15_000;

export function LocalCameraVideo({ from: camera, deviceId, channel, quality, onPlaying, onFail }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let over = false;
    let id: number | null = null;
    let decoder: VideoDecoder | null = null;
    let playing = false;
    let patience = 0;
    let needKey = true;
    const early: [number, LocalPicture | { ended: true }][] = [];

    const fail = (code: string) => {
      if (over) return;
      over = true;
      onFail(code);
    };

    const take = (message: LocalPicture | { ended: true }) => {
      if (over) return;
      if ("ended" in message) return fail(playing ? "CLOSED" : "NO_VIDEO");
      if (!decoder || decoder.state !== "configured") return;
      if (decoder.decodeQueueSize > MAX_WAITING) needKey = true;
      if (needKey && !message.key) return;
      needKey = false;
      decoder.decode(
        new EncodedVideoChunk({
          type: message.key ? "key" : "delta",
          timestamp: Math.round((message.time * 1000) / 90), // the camera counts 90 000 per second
          data: message.data,
        })
      );
    };

    // Listening first: the first picture can be here before open() has answered.
    const stopListening = camera.onData((from, message) => {
      if (id === null) early.push([from, message]);
      else if (from === id) take(message);
    });

    (async () => {
      const opened = await camera.open({ deviceId, channel, quality });
      if (!opened || "error" in opened) return fail(opened?.error ?? "NO_ANSWER");
      if (over) return void camera.close(opened.id);
      const config = { codec: opened.codec, optimizeForLatency: true };
      const { supported } = await VideoDecoder.isConfigSupported(config);
      if (over || !supported) {
        void camera.close(opened.id);
        return fail("CANNOT_DECODE");
      }
      decoder = new VideoDecoder({
        output: (frame) => {
          if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
            canvas.width = frame.displayWidth;
            canvas.height = frame.displayHeight;
          }
          canvas.getContext("2d")?.drawImage(frame, 0, 0);
          frame.close();
          if (!playing && !over) {
            playing = true;
            onPlaying();
          }
        },
        error: () => fail("CANNOT_DECODE"),
      });
      decoder.configure(config);
      id = opened.id;
      for (const [from, message] of early) if (from === id) take(message);
      early.length = 0;
      patience = window.setTimeout(() => !playing && fail("NO_VIDEO"), PICTURE_MS);
    })().catch(() => fail("NO_ANSWER"));

    return () => {
      over = true;
      window.clearTimeout(patience);
      stopListening();
      if (id !== null) void camera.close(id);
      if (decoder && decoder.state !== "closed") decoder.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the callbacks change on every render; only another camera or quality starts again
  }, [camera, deviceId, channel, quality]);

  return <canvas ref={canvasRef} className="camera-feed__video" />;
}
