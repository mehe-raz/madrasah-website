// One camera's live picture (docs/CAMERA_GUIDE.md). Nothing plays until
// "দেখুন" is pressed, and it stops by itself after a few minutes: a forgotten
// page must not use up the internet or Imou's free video data.
// hls.js plays it (Chrome, Firefox, Edge, the apps); Safari plays HLS itself.
// The link comes from GET /cameras/:id/stream-url and is short-lived; the
// camera's real address never reaches this page.
// In the Windows program a camera on the same network is watched directly
// instead (lib/localCamera.ts). From elsewhere it comes through the institution's
// own computer or phone (lib/ownServer.ts), and only when that is not possible
// through Imou. The Android app asks the own server first: its search of the
// Wi-Fi is another screen and takes long, for nothing when somebody is far away.

import { useEffect, useMemo, useRef, useState } from "react";
// hls.js ভারী — শুধু ক্যামেরা স্ট্রিম চালুর সময় dynamic import (ধাপ ৪), পেজ লোডে নয়।
import type Hls from "hls.js";
import { api } from "../lib/api";
import { C } from "../theme/colors";
import { useLanguage } from "../context/AppSettingsContext";
import { Button, Field, PasswordInput } from "./ui";
import { LocalCameraVideo } from "./LocalCameraVideo";
import { desktopCamera, hasAndroidCamera, openAndroidCamera } from "../lib/localCamera";
import { canWatchOwn, ownServerCamera } from "../lib/ownServer";
import { hostLook } from "../lib/cameraHost";
import { Icons } from "../lib/icons";
import type { CameraDirection, CameraQuality, CameraSource } from "../types";

export interface CameraFeedProps {
  cameraId: number;
  name: string;
  location: string;
  active: boolean;
  source: CameraSource;
  imouDeviceId: string;
  imouChannelId: string;
  /** Start at once, through Imou (the Android app found no camera on its network). */
  playNow?: boolean;
  /** Why the app did not play it directly, see whyText(). */
  whyImou?: string;
  /** Some of Imou's free video may have been used (called while watching). */
  onImouUse?: () => void;
}

const USE_EVERY_MS = 20_000;
// The server's token lasts 10 minutes; what is left is for turning the camera.
const APP_TOKEN_MS = 3 * 60_000;

// "searching": is it on this network? "code": it is, but its Safety Code is not known yet.
/** This network, the institution's own camera server, or the internet (Imou, or a bridge's video). */
type Route = "direct" | "own" | "internet";

type FeedState = "idle" | "searching" | "code" | "loading" | "playing" | "ended" | "error";

export function CameraFeed({ cameraId, name, location, active, source, imouDeviceId, imouChannelId, playNow, whyImou = "", onImouUse }: CameraFeedProps) {
  const { t } = useLanguage();
  const c = t.cameras;
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<FeedState>(playNow ? "loading" : "idle");
  const [route, setRoute] = useState<Route>("internet"); // also with playNow: the own server was asked before the app searched
  const own = useMemo(() => ownServerCamera(cameraId), [cameraId]);
  const local = route !== "internet";
  const [why, setWhy] = useState(whyImou);
  const [code, setCode] = useState("");
  const [savedCode, setSavedCode] = useState(false); // there is one, but the camera refused it
  // Only the newest press counts: a search takes a moment.
  const attempt = useRef(0);
  const [error, setError] = useState("");
  const [quality, setQuality] = useState<CameraQuality>("hd");
  const [turning, setTurning] = useState(false);
  const [turnError, setTurnError] = useState("");
  const canControl = active && source === "imou";

  const watching = active && (state === "loading" || state === "playing");

  const play = (next: Route, reason = "") => {
    setWhy(reason);
    attempt.current++;
    setError("");
    setTurnError("");
    setRoute(next);
    setState("loading");
  };
  const playFromElsewhere = () => play(canWatchOwn() ? "own" : "internet");
  const stop = () => {
    attempt.current++;
    setState("idle");
  };

  const searchWithApp = async () => {
    const mine = ++attempt.current;
    setState("idle");
    try {
      const token = appToken.current || (await api.cameras.appToken(cameraId)).token;
      if (mine === attempt.current) openAndroidCamera({ id: cameraId, deviceId: imouDeviceId, channel: imouChannelId, name, quality, token });
    } catch {
      if (mine === attempt.current) play("internet");
    }
  };

  const start = async () => {
    if (source !== "imou") return play("internet");
    if (hasAndroidCamera()) return canWatchOwn() ? play("own") : searchWithApp();
    const camera = desktopCamera();
    const mine = ++attempt.current;
    try {
      if (camera) {
        setError("");
        setState("searching");
        const found = await camera.find(imouDeviceId);
        if (mine !== attempt.current) return;
        if (found?.here && !found.ready) {
          setSavedCode(!!found.saved);
          if (found.saved) setError(c.localWrongCode);
          return setState("code");
        }
        return found?.here ? play("direct") : playFromElsewhere();
      }
    } catch {
      if (mine !== attempt.current) return;
    }
    playFromElsewhere();
  };

  const saveCode = async () => {
    if (!(await desktopCamera()?.saveCode(imouDeviceId, code.trim()))) return setError(c.localCodeNotSaved);
    setCode("");
    play("direct");
  };
  const retryCode = async () => {
    await desktopCamera()?.retryCode?.(imouDeviceId);
    play("direct");
  };

  const localFailed = (reason: string) => {
    // Not on through Imou by itself: that costs data. "Watch again" looks for a device anew.
    if (route === "own" && reason === "CLOSED") return setState("ended");
    if (reason === "WRONG_CODE" && route === "direct") {
      setSavedCode(true);
      setError(c.localWrongCode);
      return setState("code");
    }
    // The small picture is often of a kind this computer can show: still free.
    if (reason === "CANNOT_DECODE" && quality === "hd") {
      setQuality("sd");
      return play(route);
    }
    // The browser opens the app's screen only shortly after a press.
    if (reason === "NO_HOST" && hasAndroidCamera() && navigator.userActivation?.isActive) return void searchWithApp();
    play("internet", reason); // it went away or cannot be shown: through Imou
  };

  const changeQuality = (next: CameraQuality) => {
    if (next === quality) return;
    setQuality(next);
    if (watching || state === "error" || state === "ended") play(route, why);
  };

  const turn = async (direction: CameraDirection) => {
    setTurning(true);
    setTurnError("");
    try {
      await api.cameras.turn(cameraId, direction);
    } catch (err) {
      setTurnError(err instanceof Error ? err.message : c.turnFailed);
    } finally {
      setTurning(false);
    }
  };

  // Fetched early, so that the Android app's camera screen opens at once.
  const appToken = useRef("");
  useEffect(() => {
    if (!canControl || !hasAndroidCamera()) return;
    let timer = 0;
    api.cameras
      .appToken(cameraId)
      .then(({ token }) => {
        appToken.current = token;
        timer = window.setTimeout(() => (appToken.current = ""), APP_TOKEN_MS);
      })
      .catch(() => {}); // start() asks again
    return () => window.clearTimeout(timer);
  }, [canControl, cameraId]);

  const throughImou = watching && source === "imou" && !local;
  useEffect(() => {
    if (!throughImou || !onImouUse) return;
    const timer = window.setInterval(onImouUse, USE_EVERY_MS);
    return () => {
      window.clearInterval(timer);
      onImouUse();
    };
  }, [throughImou, onImouUse]);

  const whyText = !why ? "" : why === "NOT_FOUND" ? c.whyNotFound : why === "CANNOT_DECODE" ? c.whyCannotDecode : why === "NO_HOST" ? c.whyNoHost : why === "NO_PATH" ? c.whyNoPath : c.whyNoVideo;

  const arrows: [CameraDirection, string, typeof Icons.chevronLeft][] = [
    ["left", c.turnLeft, Icons.chevronLeft],
    ["up", c.turnUp, Icons.chevronUp],
    ["down", c.turnDown, Icons.chevronDown],
    ["right", c.turnRight, Icons.chevronRight],
  ];

  useEffect(() => {
    if (!watching || local) return;
    const video = videoRef.current;
    if (!video) return;

    let cancelled = false;
    let hls: Hls | null = null;
    let timer = 0;
    const streamError = source === "imou" && quality === "hd" ? c.hdError : c.streamError;
    const fail = (message: string) => {
      if (cancelled) return;
      setError(message);
      setState("error");
    };

    (async () => {
      const player = import("hls.js"); // while the server asks Imou for the address
      player.catch(() => {}); // reported at the "await" below
      let link: { streamUrl: string; stopAfter: number };
      try {
        link = await api.cameras.getStreamUrl(cameraId, quality);
      } catch (err) {
        return fail(err instanceof Error ? err.message : c.streamUrlFailed);
      }
      const { default: HlsLib } = await player;
      // এর মধ্যে বন্ধ করা বা পেজ বদলানো হতে পারে।
      if (cancelled) return;

      timer = window.setTimeout(() => setState("ended"), link.stopAfter * 1000);
      if (HlsLib.isSupported()) {
        hls = new HlsLib({
          // Disable web-worker so no extra worker file is needed in the build
          enableWorker: false,
          // Keep live playback close to the edge
          liveSyncDurationCount: 2,
          // A camera that was asleep needs some seconds to begin sending: ask
          // again every second. Without the "Timeout" (longest wait) hls.js
          // doubles the wait each time, and the picture comes much too late.
          manifestLoadingMaxRetry: 25,
          levelLoadingMaxRetry: 25,
          manifestLoadingRetryDelay: 1000,
          levelLoadingRetryDelay: 1000,
          manifestLoadingMaxRetryTimeout: 1000,
          levelLoadingMaxRetryTimeout: 1000,
          startFragPrefetch: true,
        });
        hls.on(HlsLib.Events.ERROR, (_evt, data) => {
          if (data.fatal) fail(streamError);
        });
        hls.loadSource(link.streamUrl);
        hls.attachMedia(video);
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.onerror = () => fail(streamError);
        video.src = link.streamUrl;
      } else {
        fail(c.hlsUnsupported);
      }
    })().catch(() => fail(c.streamUrlFailed));

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      hls?.destroy();
      video.onerror = null;
      video.removeAttribute("src");
      video.load();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- texts only; a language change must not restart the video
  }, [cameraId, watching, local, quality, source]);

  return (
    <div className="camera-feed">
      <div className="camera-feed__header">
        <span className="camera-feed__name">{name}</span>
        {location && <span className="camera-feed__location">{location}</span>}
        {watching ? (
          <Button variant="outline" onClick={stop}>
            {c.stopWatching}
          </Button>
        ) : (
          <span
            className="camera-feed__dot"
            // eslint-disable-next-line no-restricted-syntax -- color is runtime-computed (active state)
            style={{ background: active ? C.emerald : C.slate }}
            title={active ? c.active : c.inactive}
          />
        )}
      </div>

      {source === "imou" && (throughImou || (local && state === "playing")) && (
        <div className={`camera-feed__route camera-feed__route--${local ? "direct" : "imou"}`} role="status">
          <strong>{route === "own" ? c.routeOwn : local ? c.routeDirect : c.routeImou}</strong>
          <span>{route === "own" ? c.routeOwnNote : local ? c.routeDirectNote : c.routeImouNote}</span>
          {!local && whyText && <span>{whyText}</span>}
          {!local && hasAndroidCamera() && <Button onClick={searchWithApp}>{c.searchHere}</Button>}
        </div>
      )}

      <div className="camera-feed__stage">
        {!active && <div className="camera-feed__overlay">{c.cameraInactive}</div>}
        {active && state === "searching" && <div className="camera-feed__overlay">{c.localSearching}</div>}
        {active && state === "code" && (
          <div className="camera-feed__overlay">
            {error && <span className="camera-feed__overlay--error">{error}</span>}
            <Field label={c.localCodeLabel}>
              <PasswordInput value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
            </Field>
            <div className="camera-feed__code-actions">
              <Button variant="sky" solid disabled={!code.trim()} onClick={saveCode}>
                {c.watch}
              </Button>
              {savedCode && desktopCamera()?.retryCode && <Button onClick={retryCode}>{c.localRetryCode}</Button>}
              <Button onClick={playFromElsewhere}>{c.localUseImou}</Button>
            </div>
          </div>
        )}
        {active && (state === "idle" || state === "error" || state === "ended") && (
          <div className="camera-feed__overlay">
            {state === "error" && <span className="camera-feed__overlay--error">{error}</span>}
            {state === "ended" && <span>{route === "own" ? c.ownEnded : c.autoStopped}</span>}
            <Button variant="sky" solid onClick={start}>
              {state === "idle" ? c.watch : c.watchAgain}
            </Button>
          </div>
        )}
        {active && state === "loading" && <div className="camera-feed__overlay">{throughImou ? c.imouLoading : route === "own" ? c.ownLoading : c.streamLoading}</div>}
        {watching && local && (
          <LocalCameraVideo
            key={route}
            from={route === "direct" ? desktopCamera()! : own}
            deviceId={imouDeviceId}
            channel={imouChannelId}
            quality={quality}
            onPlaying={() => {
              setState("playing");
              if (route === "direct") hostLook(); // its code works: others may watch through here too
            }}
            onFail={localFailed}
          />
        )}
        {watching && !local && (
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            controls={state === "playing"}
            onPlaying={() => setState("playing")}
            className="camera-feed__video"
          />
        )}
      </div>

      {canControl && (
        <div className="camera-feed__controls">
          {watching &&
            arrows.map(([direction, label, Icon]) => (
              <Button key={direction} aria-label={label} title={label} disabled={turning} onClick={() => turn(direction)}>
                <Icon size={18} />
              </Button>
            ))}
          <span className="camera-feed__quality">
            {(["hd", "sd"] as const).map((q) => (
              <Button
                key={q}
                variant={quality === q ? "sky" : "outline"}
                aria-pressed={quality === q}
                onClick={() => changeQuality(q)}
              >
                {q === "hd" ? c.qualityHd : c.qualitySd}
              </Button>
            ))}
          </span>
          {watching && (turnError || !local) && (
            <p className={turnError ? "camera-feed__note camera-feed__overlay--error" : "camera-feed__note"} role="status">
              {turnError || c.turnHint}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
