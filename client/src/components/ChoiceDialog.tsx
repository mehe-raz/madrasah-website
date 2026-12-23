import { useCallback, useState, type ReactNode } from "react";

interface Question {
  title: string;
  message: string;
  /** One line per person or field that differs. */
  lines?: string[];
  yes: string;
  no: string;
}

/**
 * Asks one question in the middle of a save and waits for the answer:
 * `if (await ask({...})) …`. Render `dialog` once in the screen. Tapping
 * outside counts as "no", which never overwrites or adds anything.
 */
export function useChoice(): { ask: (q: Question) => Promise<boolean>; dialog: ReactNode } {
  const [open, setOpen] = useState<{ q: Question; resolve: (yes: boolean) => void } | null>(null);
  const ask = useCallback((q: Question) => new Promise<boolean>((resolve) => setOpen({ q, resolve })), []);
  const answer = (yes: boolean) => {
    open?.resolve(yes);
    setOpen(null);
  };
  const dialog = open && (
    <div role="dialog" aria-modal="true" className="modal-backdrop" onClick={() => answer(false)}>
      <div className="soft-panel-strong modal-content confirm-modal__panel choice-dialog" onClick={(e) => e.stopPropagation()}>
        <h3 className="confirm-modal__title">{open.q.title}</h3>
        <p className="confirm-modal__message">{open.q.message}</p>
        {!!open.q.lines?.length && (
          <ul className="choice-dialog__lines">
            {open.q.lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
        <div className="confirm-modal__actions">
          <button type="button" className="pill nav-chip confirm-modal__cancel" onClick={() => answer(false)}>
            {open.q.no}
          </button>
          <button type="button" className="pill nav-chip confirm-modal__confirm" onClick={() => answer(true)}>
            {open.q.yes}
          </button>
        </div>
      </div>
    </div>
  );
  return { ask, dialog };
}
