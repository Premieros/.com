import { createPortal } from 'react-dom';
import { type ReactNode, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { acquireDocumentScrollLock } from '@/lib/documentScrollLock';

interface ModalProps {
  open?: boolean;
  isOpen?: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  manageFocus?: boolean;
  centered?: boolean;
  scrollBody?: boolean;
  closeLabel?: string;
  closeDisabled?: boolean;
  size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
}

const sizes = {
  sm: 'sm:max-w-md',
  md: 'sm:max-w-lg',
  lg: 'sm:max-w-2xl',
  xl: 'sm:max-w-4xl',
  '2xl': 'sm:max-w-6xl',
};

export function Modal({ open, isOpen, onClose, title, children, size = 'md', manageFocus = false, centered = false, scrollBody = true, closeLabel = 'Close', closeDisabled = false }: ModalProps) {
  const isModalOpen = open ?? isOpen ?? false;
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isModalOpen) return;
    return acquireDocumentScrollLock();
  }, [isModalOpen]);

  useEffect(() => {
    if (!isModalOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || closeDisabled || e.defaultPrevented) return;
      const panels = document.querySelectorAll('[data-testid="modal-panel"]');
      if (panels[panels.length - 1] !== modalRef.current) return;
      onClose();
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [isModalOpen, onClose, closeDisabled]);

  useEffect(() => {
    const panel = modalRef.current;
    if (!isModalOpen || !manageFocus || !panel) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.focus({ preventScroll: true });

    const keepFocusInside = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const controls = [...panel.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [tabindex]',
      )].filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length > 0);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first || !last) {
        event.preventDefault();
        return;
      }
      const focused = document.activeElement;
      const atBoundary = focused === panel || !panel.contains(focused) || focused === (event.shiftKey ? first : last);
      if (atBoundary) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', keepFocusInside);
    return () => {
      document.removeEventListener('keydown', keepFocusInside);
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [isModalOpen, manageFocus]);

  if (!isModalOpen) return null;

  return createPortal(
    <div data-testid="modal-root" className={`fixed inset-0 z-[70] flex justify-center premier-dialog-enter ${centered ? 'items-center p-3 sm:p-4' : 'items-end p-0 sm:items-center sm:p-4'}`}>
      <div data-testid="modal-backdrop" className="absolute inset-0 bg-ui-text/40 premier-dialog-backdrop" onClick={closeDisabled ? undefined : onClose} aria-hidden="true" />
      <div
        ref={modalRef}
        data-testid="modal-panel"
        className={`relative flex w-full flex-col border border-ui-border bg-ui-surface shadow-ui-xl premier-dialog-panel ${centered ? 'max-h-[90dvh] rounded-2xl sm:rounded-[26px]' : 'h-[min(92dvh,760px)] max-h-[92dvh] rounded-t-[26px] sm:h-auto sm:max-h-[90dvh] sm:rounded-[26px]'} ${sizes[size]}`}
        tabIndex={manageFocus ? -1 : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div data-testid="modal-header" className="sticky top-0 z-10 flex min-h-14 shrink-0 items-center justify-between border-b border-ui-border bg-ui-surface/95 px-4 py-2.5 backdrop-blur sm:static sm:min-h-0 sm:bg-transparent sm:px-6 sm:py-4">
          <h2 className="min-w-0 truncate pe-3 text-base font-bold tracking-tight text-ui-text sm:text-lg">{title}</h2>
          <button
            onClick={onClose}
            disabled={closeDisabled}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-ui text-ui-subtle transition-all hover:bg-ui-page-alt hover:text-ui-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-ring disabled:cursor-wait disabled:opacity-50 touch-manipulation sm:h-8 sm:w-8"
            aria-label={closeLabel}
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div data-testid="modal-body" className={`min-h-0 flex-1 ${scrollBody ? 'overflow-y-auto overscroll-y-contain touch-manipulation px-3 py-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4' : 'flex flex-col overflow-hidden'}`}>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
