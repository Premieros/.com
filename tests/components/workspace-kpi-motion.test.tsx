import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceKpiGrid, WorkspaceKpiNumber } from '@/components/design/WorkspaceKpiMotion';

const motion = vi.hoisted(() => ({
  reduced: false,
  animate: vi.fn(),
  cancel: vi.fn(),
  stop: vi.fn(),
  stagger: vi.fn(),
}));
vi.mock('motion/react', () => ({
  animate: motion.animate,
  stagger: motion.stagger,
  useReducedMotion: () => motion.reduced,
}));

const format = (value: number) => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'EGP',
}).format(value);

describe('workspace KPI motion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    motion.reduced = false;
    motion.animate.mockReturnValue({ cancel: motion.cancel, stop: motion.stop });
  });

  it('animates direct cards in DOM reading order, once, without delaying actions', () => {
    const click = vi.fn();
    const view = render(<WorkspaceKpiGrid as="section" dir="rtl" data-testid="grid">
      <button onClick={click}>أول بطاقة</button><div>ثاني بطاقة</div>
    </WorkspaceKpiGrid>);
    const grid = screen.getByTestId('grid');
    expect(grid.tagName).toBe('SECTION');
    expect(motion.animate.mock.calls[0][0]).toEqual(Array.from(grid.children));
    expect(motion.stagger).toHaveBeenCalledOnce();
    fireEvent.click(within(grid).getByRole('button', { name: 'أول بطاقة' }));
    expect(click).toHaveBeenCalledOnce();
    view.rerender(<WorkspaceKpiGrid as="section" dir="rtl" data-testid="grid">
      <button onClick={click}>أول بطاقة</button><div>رقم جديد</div>
    </WorkspaceKpiGrid>);
    expect(motion.animate).toHaveBeenCalledOnce();
    view.unmount();
    expect(motion.cancel).toHaveBeenCalledOnce();
  });

  it('starts numbers at their actual first value and animates only later changes', () => {
    const view = render(<WorkspaceKpiNumber value={12} format={format} />);
    const visual = view.container.querySelector('[aria-hidden="true"]');
    expect(visual).toHaveTextContent(format(12).replace(/\s/g, ' '));
    expect(motion.animate).not.toHaveBeenCalled();
    view.rerender(<WorkspaceKpiNumber value={30} format={format} />);
    expect(motion.animate.mock.calls[0].slice(0, 2)).toEqual([12, 30]);
    expect(view.container.querySelector('.sr-only')).toHaveTextContent(format(30).replace(/\s/g, ' '));
    expect(visual).toHaveTextContent(format(12).replace(/\s/g, ' '));
    const callbacks = motion.animate.mock.calls[0][2];
    act(() => callbacks.onUpdate(24));
    expect(visual).toHaveTextContent(format(24).replace(/\s/g, ' '));
    act(() => callbacks.onComplete());
    expect(visual).toHaveTextContent(format(30).replace(/\s/g, ' '));
  });

  it('disables both types of motion with reduced motion on', () => {
    motion.reduced = true;
    const view = render(<WorkspaceKpiGrid><WorkspaceKpiNumber value={12} format={format} /></WorkspaceKpiGrid>);
    view.rerender(<WorkspaceKpiGrid><WorkspaceKpiNumber value={30} format={format} /></WorkspaceKpiGrid>);
    expect(motion.animate).not.toHaveBeenCalled();
    expect(view.container.querySelector('[aria-hidden="true"]')).toHaveTextContent(format(30).replace(/\s/g, ' '));
  });
});
