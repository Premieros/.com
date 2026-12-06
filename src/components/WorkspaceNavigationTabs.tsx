import { useLayoutEffect, useRef } from 'react';
import { NavLink } from 'react-router-dom';
import { prefetchAppRoute } from '@/core/navigation/prefetch';

type WorkspaceTab = { href: string; label: string };
export function WorkspaceNavigationTabs({ links, pathname, label }: {
  links: WorkspaceTab[]; pathname: string; label: string;
}) {
  const track = useRef<HTMLElement>(null);
  const names = links.map(({ href, label }) => href + ':' + label).join('|');
  useLayoutEffect(() => {
    const node = track.current;
    if (!node) return;
    const selected = node.querySelector<HTMLAnchorElement>('[aria-current="page"]');
    const sync = () => {
      const activeBox = selected?.getBoundingClientRect();
      const host = node.getBoundingClientRect();
      node.style.setProperty('--tab-offset', `${activeBox ? activeBox.left - host.left : 0}px`);
      node.style.setProperty('--tab-width', `${activeBox?.width ?? 0}px`);
    };
    sync();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    observer?.observe(node);
    if (selected) observer?.observe(selected);
    return () => observer?.disconnect();
  }, [pathname, names]);

  if (links.length <= 1) return null;
  return (
    <nav ref={track} aria-label={label} data-testid="workspace-main-tabs" className="premier-main-tabs">
      <span aria-hidden="true" className="premier-tabs-pill" />
      {links.map(({ href, label: name }) => (
        <NavLink key={href} to={href} end={href === '/dashboard'}
          onFocus={() => prefetchAppRoute(href)} onPointerEnter={() => prefetchAppRoute(href)}>
          {name}
        </NavLink>
      ))}
    </nav>
  );
}
