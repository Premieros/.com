import { useEffect, useRef, useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { AlertTriangle } from 'lucide-react';

interface ConfirmDialogProps {
  open?: boolean;
  isOpen?: boolean;
  onClose: () => void;
  onConfirm: () => unknown;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export function ConfirmDialog({ open, isOpen, onClose, onConfirm, title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel' }: ConfirmDialogProps) {
  const isDialogOpen = open ?? isOpen ?? false;
  const locked = useRef(false);
  const generation = useRef(0);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const ar = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  useEffect(() => {
    const id = ++generation.current;
    locked.current = false;
    setPending(false); setUncertain(false);
    return () => { if (generation.current === id) generation.current++; };
  }, [isDialogOpen]);

  const confirm = () => {
    if (locked.current || !isDialogOpen) return;
    locked.current = true;
    const id = generation.current;
    try {
      const response = onConfirm();
      if (response && (typeof response === 'object' || typeof response === 'function') && 'then' in response) {
        setPending(true);
        // Only callbacks returning a real awaited outcome keep the dialog
        // open. Preserve the original synchronous confirmation contract.
        void Promise.resolve(response).then(() => {
          if (id !== generation.current) return;
          setPending(false);
          onClose();
        }, () => {
          if (id !== generation.current) return;
          setPending(false); setUncertain(true);
        });
      } else onClose();
    } catch {
      setUncertain(true);
    }
  };

  return (
    <Modal open={isDialogOpen} onClose={onClose} closeDisabled={pending} title={title} size="sm">
      <div className="flex flex-col gap-5">
        <div className="flex items-start gap-3">
          <div className="flex-shrink-0 w-10 h-10 rounded-xl bg-ui-warning-soft flex items-center justify-center">
            <AlertTriangle className="w-5 h-5 text-ui-warning" />
          </div>
          <p className="text-sm text-ui-muted pt-2 leading-relaxed">{message}</p>
        </div>
        {uncertain && <p role="alert" className="text-sm text-ui-danger">{ar
          ? 'تعذر تأكيد النتيجة. راجع السجل قبل تكرار الإجراء.'
          : 'The outcome could not be confirmed. Review the record before repeating the action.'}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={pending} onClick={onClose}>{cancelLabel}</Button>
          <Button variant="danger" busy={pending} busyLabel={ar ? 'جارٍ التنفيذ…' : 'Processing…'} disabled={uncertain} onClick={confirm}>{confirmLabel}</Button>
        </div>
      </div>
    </Modal>
  );
}
