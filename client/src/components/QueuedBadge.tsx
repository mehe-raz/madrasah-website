import { useLanguage } from "../context/AppSettingsContext";
import type { QueuedChange } from "../lib/syncPolicy";
import { C } from "../theme/colors";
import { Badge } from "./Badge";

/** "Waiting to be sent" / "needs attention" next to an entry changed on this phone. */
export function QueuedBadge({ change }: { change: QueuedChange | undefined }) {
  const { t } = useLanguage();
  if (!change) return null;
  if (change.failed) return <Badge label={t.offline.changeFailed} color={C.rose} />;
  return <Badge label={change.deleted ? t.offline.deleteWaiting : t.offline.editWaiting} color={C.amber} />;
}
