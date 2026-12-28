import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';

export const WorkspaceToolbarTarget = createContext<HTMLElement | null | undefined>(undefined);

export const WorkspacePrimaryActionTarget = createContext<HTMLElement | null | undefined>(undefined);

export const WorkspaceTitleTarget = createContext<HTMLElement | null | undefined>(undefined);

export const WorkspaceFilterTarget = createContext<HTMLElement | null | undefined>(undefined);

export function WorkspaceControls({ children, filters = false, active = false }: { children: ReactNode; filters?: boolean; active?: boolean }) {
  const toolbar = useContext(WorkspaceToolbarTarget);
  const filterTarget = useContext(WorkspaceFilterTarget);
  const target = filters && filterTarget !== undefined ? filterTarget : toolbar;
  const controls = <div data-testid={filters ? 'page-filters' : 'page-actions'} data-filter-active={filters && active ? '' : undefined} className={filters ? 'min-w-0' : 'flex min-w-0 flex-wrap items-center gap-2'}>{children}</div>;
  if (target === undefined) return controls;
  return target ? createPortal(controls, target) : null;
}

/** Position a tool menu independently of its horizontally scrolling row. */
export function anchorWorkspacePanel(wrapper: HTMLElement, trigger: HTMLElement, preferredWidth: number, align: 'start' | 'end' = 'start') {
  const margin = 12, gap = 6;
  const bounds = trigger.getBoundingClientRect();
  const row = wrapper.closest('[data-testid="page-top-controls"], [data-testid="data-table-tools-row"]')?.getBoundingClientRect();
  if (row && (bounds.right <= row.left || bounds.left >= row.right)) return false;
  const rtl = getComputedStyle(trigger).direction === 'rtl';
  const width = Math.min(preferredWidth, window.innerWidth - margin * 2);
  const start = (align === 'start') === rtl ? bounds.right - width : bounds.left;
  const left = Math.max(margin, Math.min(start, window.innerWidth - margin - width));
  const top = Math.max(margin, Math.min(bounds.bottom + gap, window.innerHeight - 156));
  wrapper.style.setProperty('--premier-anchor-left', `${left}px`);
  wrapper.style.setProperty('--premier-anchor-top', `${top}px`);
  wrapper.style.setProperty('--premier-anchor-width', `${width}px`);
  wrapper.style.setProperty('--premier-anchor-height', `${Math.max(80, Math.min(480, window.innerHeight - top - margin))}px`);
  return true;
}

export function WorkspaceDisclosure({ label, children, testId, closeKey, className = '', align = 'end' }: {
  label: ReactNode; children: ReactNode; testId?: string; closeKey?: string; className?: string; align?: 'start' | 'end';
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  useEffect(() => {
    const panel = details.current;
    if (!panel) return;
    panel.open = false;
    const singleRow = panel.closest('[data-premier-single-row-tools="true"]');
    const reviewedFilter = panel.dataset.testid === 'workspace-filters' && panel.closest('[data-premier-catalog-supply="true"], [data-premier-reviewed-register="true"]');
    const updateFilterAnchor = () => {
      if (!panel.open || !trigger.current) return;
      if (singleRow && !anchorWorkspacePanel(panel, trigger.current, 400, align)) { panel.open = false; return; }
      panel.style.setProperty('--premier-disclosure-top', `${Math.ceil(trigger.current.getBoundingClientRect().bottom) + 6}px`);
    };
    if (reviewedFilter) {
      panel.addEventListener('toggle', updateFilterAnchor);
      window.addEventListener('resize', updateFilterAnchor);
      window.addEventListener('scroll', updateFilterAnchor, true);
    }
    const dismiss = (event: PointerEvent | FocusEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('[data-testid="modal-root"]')) return;
      if (panel.open && target instanceof Node && !panel.contains(target)) panel.open = false;
    };
    const dismissWithEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !panel.open || !(event.target instanceof Node) || !panel.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      panel.open = false;
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', dismissWithEscape, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', dismissWithEscape, true);
      if (reviewedFilter) {
        panel.removeEventListener('toggle', updateFilterAnchor);
        window.removeEventListener('resize', updateFilterAnchor);
        window.removeEventListener('scroll', updateFilterAnchor, true);
        panel.style.removeProperty('--premier-disclosure-top');
      }
    };
  }, [closeKey, align]);

  return <details ref={details} data-testid={testId} className={`relative shrink-0 ${className}`}>
    <summary ref={trigger} className="workspace-disclosure-trigger flex min-h-9 sm:min-h-10 cursor-pointer list-none items-center gap-1.5 rounded-full border border-ui-border bg-ui-surface px-2.5 sm:px-3 text-xs font-semibold text-ui-text transition hover:border-ui-border-strong hover:bg-ui-page-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-ui-ring [&::-webkit-details-marker]:hidden">
      {label}<ChevronDown size={14} aria-hidden="true" />
    </summary>
    <div className={`fixed inset-x-3 top-[74px] z-[75] max-h-[min(68dvh,30rem)] overflow-y-auto overscroll-contain rounded-[20px] border border-ui-border bg-ui-surface p-3.5 shadow-ui-xl sm:absolute sm:inset-x-auto sm:top-full sm:mt-1.5 sm:w-[min(25rem,calc(100vw-2rem))] ${align === 'start' ? 'sm:start-0' : 'sm:end-0'}`}>
      {children}
    </div>
  </details>;
}

function revealActiveWorkspaceTab(node: HTMLDivElement) {
  const active = node.querySelector('[aria-current="page"]');
  if (!active?.getClientRects().length) return;
  const trackBounds = node.getBoundingClientRect();
  const tabBounds = active.getBoundingClientRect();
  if (tabBounds.left < trackBounds.left) node.scrollLeft += tabBounds.left - trackBounds.left;
  else if (tabBounds.right > trackBounds.right) node.scrollLeft += tabBounds.right - trackBounds.right;
}

export function WorkspaceScrollRow({ children, className = '', activePath }: { children: ReactNode; className?: string; activePath?: string }) {
  const { lang } = useLanguage();
  const rtl = lang === 'ar';
  const viewport = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const overflow = edges.start || edges.end;

  useEffect(() => {
    const node = viewport.current;
    if (node) revealActiveWorkspaceTab(node);
  }, [activePath, rtl, overflow]);

  useEffect(() => {
    const node = viewport.current;
    const content = track.current;
    if (!node || !content) return;
    function update() {
      if (!node) return;
      const offset = Math.abs(node.scrollLeft);
      const next = { start: offset > 2, end: node.scrollWidth - node.clientWidth - offset > 2 };
      setEdges(previous => previous.start === next.start && previous.end === next.end ? previous : next);
    }
    // Keep the active destination in view when the viewport changes size
    // even if the overflow flag was already true. Do not jump on user scroll.
    let resizeFrame = 0;
    const updateGeometry = () => {
      update();
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        revealActiveWorkspaceTab(node);
        update();
      });
    };
    updateGeometry();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateGeometry);
    observer?.observe(node);
    observer?.observe(content);
    node.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', updateGeometry);
    return () => {
      cancelAnimationFrame(resizeFrame);
      observer?.disconnect();
      node.removeEventListener('scroll', update);
      window.removeEventListener('resize', updateGeometry);
    };
  }, [rtl]);

  function move(towardsEnd: boolean) {
    const node = viewport.current;
    if (!node) return;
    const forward = rtl ? -1 : 1;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    node.scrollBy({ left: node.clientWidth * 0.8 * forward * (towardsEnd ? 1 : -1), behavior: reduced ? 'auto' : 'smooth' });
  }

  const Previous = rtl ? ChevronRight : ChevronLeft;
  const Next = rtl ? ChevronLeft : ChevronRight;
  const arrow = 'grid h-8 w-8 shrink-0 place-items-center rounded-full border border-ui-border bg-ui-surface text-ui-text disabled:opacity-30';
  return <div className={`flex min-w-0 items-center gap-1 ${className}`}>
    {overflow && <button type="button" className={arrow} aria-label={rtl ? 'تمرير نحو البداية' : 'Scroll toward start'} disabled={!edges.start} onClick={() => move(false)}><Previous size={16} aria-hidden="true" /></button>}
    <div ref={viewport} className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div ref={track} className="flex w-max min-w-full items-center gap-2">{children}</div>
    </div>
    {overflow && <button type="button" className={arrow} aria-label={rtl ? 'تمرير نحو النهاية' : 'Scroll toward end'} disabled={!edges.end} onClick={() => move(true)}><Next size={16} aria-hidden="true" /></button>}
  </div>;
}
