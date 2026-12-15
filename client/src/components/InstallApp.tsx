import { useState, useSyncExternalStore } from "react";
import { Button } from "./ui/Button";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
}

declare global {
  interface Window {
    __installPrompt?: InstallPromptEvent | null;
    __appInstalled?: boolean;
  }
}

type Mode = "prompt" | "ios" | "hidden";

function getMode(): Mode {
  const nav = navigator as Navigator & { standalone?: boolean };
  if (window.__appInstalled || nav.standalone || window.matchMedia("(display-mode: standalone)").matches) return "hidden";
  if (window.__installPrompt) return "prompt";
  // iPhone/iPad-এ beforeinstallprompt নেই; iPadOS নিজেকে Mac বলে পরিচয় দেয়।
  const isIos = /iphone|ipad|ipod/i.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
  return isIos ? "ios" : "hidden";
}

function subscribe(onChange: () => void) {
  window.addEventListener("pwa-install-change", onChange);
  return () => window.removeEventListener("pwa-install-change", onChange);
}

export function InstallApp() {
  const mode = useSyncExternalStore(subscribe, getMode);
  const [showHint, setShowHint] = useState(false);

  if (mode === "hidden") return null;

  const handleClick = async () => {
    if (mode === "ios") {
      setShowHint((v) => !v);
      return;
    }
    const event = window.__installPrompt;
    if (!event) return;
    // একটি prompt event একবারই ব্যবহার করা যায়।
    window.__installPrompt = null;
    await event.prompt();
    window.dispatchEvent(new Event("pwa-install-change"));
  };

  return (
    <div className="install-app">
      <Button variant="teal" onClick={handleClick} title="অ্যাপ ইনস্টল করুন" aria-label="অ্যাপ ইনস্টল করুন">
        ইনস্টল
      </Button>
      {showHint && (
        <div className="install-app__hint" role="status">
          Safari-তে Share বাটন চাপুন, তারপর “Add to Home Screen” বেছে নিন।
        </div>
      )}
    </div>
  );
}
