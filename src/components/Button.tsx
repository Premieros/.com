import { type ButtonHTMLAttributes, type ReactNode, useEffect, useRef, useState, type MouseEvent } from 'react';

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'outline' | 'success' | 'warning';
type Size = 'sm' | 'md' | 'lg' | 'xl';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  children: ReactNode;
  ripple?: boolean;
  /** Actual in-flight state, never inferred from validation-disabled. */
  busy?: boolean;
  busyLabel?: ReactNode;
  keepAccessibleLabel?: boolean;
}

const variants: Record<Variant, string> = {
  primary: 'bg-ui-primary hover:bg-ui-primary-hover text-ui-primary-fg shadow-ui-sm active:bg-ui-primary-active',
  secondary: 'bg-ui-page-alt hover:bg-ui-primary-soft text-ui-text border border-ui-border',
  danger: 'bg-ui-danger hover:bg-ui-danger-hover text-ui-danger-fg shadow-ui-sm active:bg-ui-danger-active',
  ghost: 'hover:bg-ui-page-alt text-ui-text',
  outline: 'bg-ui-surface border border-ui-border-strong hover:bg-ui-page-alt text-ui-text shadow-ui-sm',
  success: 'bg-ui-success hover:bg-ui-success-hover text-ui-success-fg shadow-ui-sm active:bg-ui-success-active',
  warning: 'bg-ui-warning hover:bg-ui-warning-hover text-ui-warning-fg shadow-ui-sm active:bg-ui-warning-active',
};

const sizes: Record<Size, string> = {
  sm: 'px-3.5 py-1.5 text-sm rounded-full',
  md: 'px-4 py-2 text-sm rounded-full',
  lg: 'px-6 py-3 text-base rounded-full',
  xl: 'px-8 py-4 text-lg rounded-full',
};

export function Button({ variant = 'primary', size = 'md', children, className = '', ripple = true, type = 'button',
  onClick, disabled, busy = false, busyLabel, keepAccessibleLabel = false, 'aria-busy': announceBusy, onPointerDown, onPointerUp, onPointerCancel, onPointerLeave, ...props }: ButtonProps) {
  const [pressed, setPressed] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unavailable = !!disabled || busy;
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);
  useEffect(() => { if (unavailable) setPressed(false); }, [unavailable]);

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    // A visual acknowledgement is not a success or a synthetic click.
    // The original handler, native form behavior and specific operation
    // guards remain authoritative. No global debounce of legitimate taps.
    if (ripple && !unavailable) {
      if (timer.current !== null) clearTimeout(timer.current);
      setAcknowledged(true);
      timer.current = setTimeout(() => { setAcknowledged(false); timer.current = null; }, 160);
    }
    onClick?.(e);
  };

  return (
    <button
      type={type}
      data-premier-pressable=""
      data-pressed={!unavailable && (pressed || acknowledged) ? 'true' : undefined}
      data-pending={busy ? 'true' : undefined}
      aria-busy={busy || announceBusy || undefined}
      disabled={unavailable}
      className={`relative min-h-11 lg:min-h-0 touch-manipulation select-none overflow-hidden inline-flex items-center justify-center gap-2 font-medium transition-colors duration-150 motion-safe:active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-ring focus-visible:ring-offset-1 focus-visible:ring-offset-ui-page disabled:opacity-50 disabled:cursor-not-allowed ${variants[variant]} ${sizes[size]} ${className}`}
      onPointerDown={(event) => {
        if (!unavailable && event.isPrimary && event.button === 0) setPressed(true);
        onPointerDown?.(event);
      }}
      onPointerUp={(event) => { setPressed(false); onPointerUp?.(event); }}
      onPointerCancel={(event) => { setPressed(false); onPointerCancel?.(event); }}
      onPointerLeave={(event) => { setPressed(false); onPointerLeave?.(event); }}
      onClick={handleClick}
      {...props}
    >
      {busyLabel === undefined ? children : <span className="inline-grid min-w-0 items-center justify-items-center">
        <span className="col-start-1 row-start-1 inline-flex items-center justify-center gap-2" style={{opacity: busy ? 0 : 1}} aria-hidden={(busy && !keepAccessibleLabel) || undefined}>{children}</span>
        <span className="col-start-1 row-start-1 inline-flex items-center justify-center gap-2" style={{visibility: busy ? 'visible' : 'hidden'}} aria-hidden={!busy || keepAccessibleLabel || undefined}>
          <span aria-hidden="true" className="premier-pending-spinner" />{busyLabel}
        </span>
      </span>}
    </button>
  );
}
