import { isDesktopApp } from "./desktopCopy";

/** Running as an installed app (Windows software, Android app, home-screen icon)
 *  rather than in a normal browser tab. Only decides what to show, never who may do what. */
export function isInstalledApp(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return isDesktopApp() || !!nav.standalone || window.matchMedia("(display-mode: standalone)").matches;
}
