/** What happened, said once at the bottom of the screen: toasts, and the request helper that raises one on failure. */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useT, type Translate } from '../../i18n/i18n';
import { cn } from '../cn';

interface Toast {
  id: string;
  message: string;
  action?: { label: string; run: () => void };
}

const ToastContext = createContext<(message: string, action?: Toast['action']) => void>(() => {});
export const useToast = () => useContext(ToastContext);

/**
 * A toast from code that is not a component.
 *
 * `useToast` needs a render to be called from, and an adapter answering a click
 * on the document — the packaged app opening a file — has none. It says what
 * went wrong through the window instead, already in the reader's words, and the
 * host that is mounted shows it.
 */
export const TOAST_EVENT = 'kolibri:toast';

/**
 * The snackbar's surface, on its own so the design catalogue can show the
 * same one at rest rather than a copy of it that drifts.
 */
export const snackbar = 'flex min-h-12 max-w-[min(32rem,calc(100vw-32px))] items-center gap-3 rounded bg-fg py-2.5 ps-4 pe-2 text-body text-bg shadow';

export function ToastHost({ children }: { children: ReactNode }) {
  const t = useT();
  const [toasts, setToasts] = useState<Toast[]>([]);

  const push = useCallback((message: string, action?: Toast['action']) => {
    const id = crypto.randomUUID();
    setToasts((current) => [...current.slice(-2), { id, message, action }]);
    const leave = () => {
      // Not from under a pointer or the focus: an Undo somebody has reached is an Undo they are about to press.
      // A finger is no pointer that stays: what it has touched last is "hovered" until it touches something else.
      const reached = window.matchMedia('(hover: hover)').matches ? ':hover, :focus-within' : ':focus-within';
      if (document.getElementById(`toast-${id}`)?.matches(reached)) setTimeout(leave, 1000);
      else setToasts((current) => current.filter((t) => t.id !== id));
    };
    setTimeout(leave, action ? 7000 : 3200);
  }, []);

  /*
   * The key everybody has for it. The toast is the last thing in the document,
   * and seven seconds of Tab from the row somebody has just changed do not reach
   * it. In a field the key takes back what was typed there, as it always has.
   */
  const undo = toasts.findLast((toast) => toast.action?.label === t('action.undo'));
  useEffect(() => {
    if (!undo) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'z' || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('input:not([type=checkbox]), textarea, select, [contenteditable], [role=textbox]')) return;
      event.preventDefault();
      undo.action!.run();
      setToasts((current) => current.filter((toast) => toast.id !== undo.id));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [undo]);

  useEffect(() => {
    const onToast = (event: Event) => {
      const message = (event as CustomEvent<unknown>).detail;
      if (typeof message === 'string' && message) push(message);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => window.removeEventListener(TOAST_EVENT, onToast);
  }, [push]);

  return (
    <ToastContext.Provider value={push}>
      {children}
      {createPortal(
        // Centred above the bottom bar on a phone, and in the corner of the
        // eye on a desktop. Inverse, so it is the one thing on the screen that
        // is not one of the screen's own surfaces — the Material snackbar.
        // Spanning the window rather than hung from its middle: a box that
        // starts at 50% has only the other half to be wide in, and a sentence
        // of two lines came out as nine on a phone. Above the bar over a
        // selection while there is one, see `useSelectionBar`, and under a menu
        // that opens from it, see `overMessages`.
        //
        // The area is what announces and not each message, because an open
        // sheet hides everything else on the page from a screen reader, and
        // leaves out only what says `aria-live` itself: the message and its
        // Undo were on the screen, over the sheet, and did not exist.
        <div
          aria-live="polite"
          className="pointer-events-none fixed inset-x-4 bottom-[max(calc(80px+env(safe-area-inset-bottom)),calc(var(--selection-bar,0px)+8px))] z-[100] flex flex-col items-center gap-2 min-[600px]:bottom-[max(24px,calc(var(--selection-bar,0px)+8px))]"
        >
          {toasts.map((toast) => (
            <div
              // `toast` draws nothing; the walkthrough finds an undo by it.
              className={cn(snackbar, 'toast pointer-events-auto animate-in motion-reduce:animate-none')}
              key={toast.id}
              id={`toast-${toast.id}`}
            >
              <span className={toast.action ? undefined : 'pe-2'}>{toast.message}</span>
              {toast.action && (
                <button
                  type="button"
                  className="h-9 shrink-0 rounded-sm px-3 font-semibold underline-offset-4 hover:underline outline-none focus-visible:ring-2 focus-visible:ring-bg"
                  onClick={() => {
                  toast.action!.run();
                  setToasts((current) => current.filter((t) => t.id !== toast.id));
                }}>
                  {toast.action.label}
                </button>
              )}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

/** What a failed request says: the server's words, or a generic line. */
export const failure = (error: unknown, t: Translate): string =>
  (error instanceof Error && error.message) || t('common.somethingWentWrong');

/**
 * A button's request, one at a time, and a toast when it fails (UX-08).
 * The ref refuses a second click that lands before `busy` has re-rendered.
 */
export function useAction() {
  const t = useT();
  const toast = useToast();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (work: () => Promise<unknown>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    try {
      await work();
      return true;
    } catch (error) {
      toast(failure(error, t));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, [t, toast]);
  return { busy, run };
}
