import { useCallback, useEffect, useRef, useState } from "react";
import { getAllOutboxEntries } from "../lib/offlineDb";
import { DATA_CHANGED_EVENT } from "../lib/offlineFallback";
import type { Book } from "../lib/offlineLedger";
import { queuedChanges, type QueuedChange } from "../lib/syncPolicy";

/**
 * Edits / deletes of money entries that are still only on this phone, so the
 * list can show them. Calls onSent once such a change has reached the server.
 */
export function useQueuedChanges(book: Book, onSent: () => void) {
  const [changes, setChanges] = useState<Map<number, QueuedChange>>(new Map());
  const waiting = useRef(0);
  const sent = useRef(onSent);
  useEffect(() => {
    sent.current = onSent;
  });

  const refresh = useCallback(async () => {
    const next = queuedChanges(book, await getAllOutboxEntries().catch(() => []));
    const fewer = next.size < waiting.current;
    waiting.current = next.size;
    setChanges(next);
    return fewer;
  }, [book]);

  useEffect(() => {
    const check = () => void refresh().then((fewer) => fewer && sent.current());
    check();
    window.addEventListener(DATA_CHANGED_EVENT, check);
    // Also notices a change dropped, refused or resolved in the sync centre.
    const timer = window.setInterval(check, 5000);
    return () => {
      window.removeEventListener(DATA_CHANGED_EVENT, check);
      window.clearInterval(timer);
    };
  }, [refresh]);

  /** The entry as it will be once everything is sent. A refused edit is not shown: the server's values stand. */
  const withChanges = <T extends { id: number }>(row: T): T => {
    const change = changes.get(row.id);
    return change && !change.failed ? { ...row, ...change.fields } : row;
  };
  return { changes, withChanges, refresh };
}
