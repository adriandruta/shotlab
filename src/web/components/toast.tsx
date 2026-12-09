import { CircleAlert, CircleCheck, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { messageOf } from '../lib/api.ts';

interface Toast {
  id: number;
  kind: 'success' | 'error';
  text: string;
}

interface Notify {
  success: (text: string) => void;
  error: (error: unknown) => void;
}

const NotifyContext = createContext<Notify | null>(null);
const LIFETIME = { success: 3500, error: 9000 };
let nextId = 1;

export function useNotify(): Notify {
  const notify = useContext(NotifyContext);
  if (!notify) throw new Error('ToastProvider is missing');
  return notify;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const add = useCallback((kind: Toast['kind'], text: string) => {
    // Repeating the same message would only fill the screen.
    setToasts((list) => [
      ...list.filter((toast) => toast.text !== text).slice(-2),
      { id: nextId++, kind, text },
    ]);
  }, []);
  const remove = useCallback(
    (id: number) => setToasts((list) => list.filter((toast) => toast.id !== id)),
    [],
  );
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Opening it again puts it in front of a dialog that was opened in the meantime.
    if (region.current?.matches(':popover-open')) region.current.hidePopover();
    if (toasts.length > 0) region.current?.showPopover();
  }, [toasts]);
  const notify = useMemo<Notify>(
    () => ({
      success: (text) => add('success', text),
      error: (error) => add('error', messageOf(error)),
    }),
    [add],
  );
  return (
    <NotifyContext value={notify}>
      {children}
      <div ref={region} popover="manual" className="toasts" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <ToastView key={toast.id} toast={toast} onClose={remove} />
        ))}
      </div>
    </NotifyContext>
  );
}

function ToastView({ toast, onClose }: { toast: Toast; onClose: (id: number) => void }) {
  useEffect(() => {
    const timer = setTimeout(() => onClose(toast.id), LIFETIME[toast.kind]);
    return () => clearTimeout(timer);
  }, [toast, onClose]);
  const Icon = toast.kind === 'success' ? CircleCheck : CircleAlert;
  return (
    <div className={`toast toast-${toast.kind}`}>
      <Icon size={17} aria-hidden />
      <span>{toast.text}</span>
      <button type="button" aria-label="Dismiss" onClick={() => onClose(toast.id)}>
        <X size={15} aria-hidden />
      </button>
    </div>
  );
}
