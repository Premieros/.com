import { Component, type ReactNode } from 'react';

/** A cosmetic opt-in must never disable an operational list if its lazy chunk fails. */
export class OptionalDesktopTableBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { console.warn('Premier optional desktop table unavailable; using existing table.'); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function DeferredDesktopTable({render}:{render:()=>ReactNode}) { return <>{render()}</>; }
