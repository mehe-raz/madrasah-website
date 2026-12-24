import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { AppSettingsProvider } from "./context/AppSettingsContext";
import { PublicSiteProvider } from "./context/PublicSiteContext";
import { startHost } from "./lib/cameraHost";
import { rememberAndroidApp } from "./lib/localCamera";
import { initOfflineSync } from "./lib/offlineSync";
import { registerServiceWorker } from "./lib/swUpdate";
import "./index.css";

rememberAndroidApp();
initOfflineSync();
startHost();

const cached = localStorage.getItem("madrasah-settings");
if (cached) {
  try {
    const { theme } = JSON.parse(cached);
    document.documentElement.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
  } catch {
    /* ignore */
  }
}

registerServiceWorker();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppSettingsProvider>
      <PublicSiteProvider>
        <App />
      </PublicSiteProvider>
    </AppSettingsProvider>
  </StrictMode>
);
