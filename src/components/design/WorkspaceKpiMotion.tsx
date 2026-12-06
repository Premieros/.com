import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react';
import { animate, stagger, useReducedMotion } from 'motion/react';

type GridProps = ComponentPropsWithoutRef<'div'> & { as?: 'div' | 'section' };

export function WorkspaceKpiGrid({ as: Tag = 'div', children, ...props }: GridProps) {
  const grid = useRef<HTMLElement | null>(null);
  const reduceMotion = useReducedMotion();

  useLayoutEffect(() => {
    if (reduceMotion || !grid.current?.children.length) return;
    const cards = Array.from(grid.current.children);
    const animation = animate(cards, { opacity: [0.74, 1], translate: ['0 6px', '0 0px'] }, {
      duration: 0.19, delay: stagger(0.028), ease: 'easeOut',
    });
    return () => animation.cancel();
  }, [reduceMotion]);

  return <Tag ref={(element) => { grid.current = element; }} {...props}>{children}</Tag>;
}

type NumberProps = { value: number; format: (value: number) => string };

export function WorkspaceKpiNumber({ value, format }: NumberProps) {
  const reduceMotion = useReducedMotion();
  const visual = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);
  const exact = format(value);

  useLayoutEffect(() => {
    const element = visual.current;
    if (!element) return;
    if (reduceMotion || shown.current === value || !Number.isFinite(shown.current) || !Number.isFinite(value)) {
      shown.current = value;
      element.textContent = exact;
      return;
    }
    element.textContent = format(shown.current);
    const animation = animate(shown.current, value, {
      duration: 0.24,
      ease: 'easeOut',
      onUpdate: (next) => {
        shown.current = next;
        element.textContent = format(next);
      },
      onComplete: () => {
        shown.current = value;
        element.textContent = exact;
      },
    });
    return () => animation.stop();
  }, [exact, format, reduceMotion, value]);

  return <><span className="sr-only">{exact}</span><span aria-hidden="true" ref={visual}>{exact}</span></>;
}
