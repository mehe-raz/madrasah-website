import { useState, useSyncExternalStore } from "react";
import { useLanguage } from "../context/AppSettingsContext";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import { SyncCenter } from "./SyncCenter";
import { applyUpdate, getUpdateAvailable, subscribeUpdateAvailable } from "../lib/swUpdate";
import { getStaleSince, subscribeStale } from "../lib/staleData";
import { dataAge } from "../lib/syncPolicy";

/**
 * Renders nothing while online with an empty outbox and no pending app
 * update — this only appears when there's something the user actually needs
 * to know: no connection, entries still waiting to reach the server, and/or
 * a new app version waiting to be activated.
 *
 * Placed once in Layout.tsx (staff) and GuardianShell.tsx (guardian) so it's
 * visible across every authenticated screen rather than duplicated per page.
 */
export function OfflineStatusBar() {
  const { online, pendingCount, failedCount } = useOnlineStatus();
  const [centerOpen, setCenterOpen] = useState(false);
  const { t, tr } = useLanguage();
  const staleSince = useSyncExternalStore(subscribeStale, getStaleSince);
  const updateAvailable = useSyncExternalStore(subscribeUpdateAvailable, getUpdateAvailable);

  const showStatus = !online || pendingCount > 0 || failedCount > 0 || !!staleSince;
  const ageText = (cachedAt: string) => {
    const { unit, count } = dataAge(cachedAt);
    const key = unit === "minute" ? "offline.ageMinute" : unit === "hour" ? "offline.ageHour" : "offline.ageDay";
    return tr("offline.dataAge", { age: tr(key, { n: count }) });
  };

  if (!showStatus && !updateAvailable && !centerOpen) return null;

  return (
    <>
      {showStatus && (
        <div
          role="status"
          className={`offline-bar ${online ? "offline-bar--online" : "offline-bar--offline"}`}
        >
          <span aria-hidden className="offline-bar__dot" />
          <span>{online ? t.offline.online : t.offline.offline}</span>
          {staleSince && <span className="offline-bar__pending">· {ageText(staleSince)}</span>}
          {pendingCount > 0 && (
            <span className="offline-bar__pending">
              · {tr("offline.pendingSync", { count: pendingCount })}
            </span>
          )}
          {failedCount > 0 && (
            <span className="offline-bar__failed">· {tr("syncCenter.failedCount", { count: failedCount })}</span>
          )}
          {(pendingCount > 0 || failedCount > 0) && (
            <button type="button" className="pill nav-chip offline-bar__open" onClick={() => setCenterOpen(true)}>
              {t.syncCenter.open}
            </button>
          )}
        </div>
      )}
      {centerOpen && <SyncCenter onClose={() => setCenterOpen(false)} />}
      {updateAvailable && (
        <div role="status" className="offline-bar offline-bar--update">
          <span aria-hidden className="offline-bar__dot" />
          <span>{t.offline.updateAvailable}</span>
          <button type="button" className="offline-bar__action" onClick={applyUpdate}>
            {t.offline.updateRefresh}
          </button>
        </div>
      )}
    </>
  );
}
