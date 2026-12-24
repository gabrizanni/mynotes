import { useLayoutEffect, useRef } from "react";

import type { Route } from "../state/routes";

/** The page a route shows. A search, a filter or another week is still the same page. */
function pageOf(route: Route): string {
  switch (route.name) {
    case "course":
      return `course/${route.code}/${route.tab}`;
    case "lesson":
      return `lesson/${route.id}`;
    case "settings":
      return `settings/${route.section}`;
    default:
      return route.name;
  }
}

/**
 * All pages scroll in the same <main>: each opens from its top, and on the way back is where it was left.
 * When the link that was followed is gone, the focus goes to the page, not to nowhere.
 */
export function usePagePlace(route: Route) {
  const main = useRef<HTMLElement>(null);
  const page = pageOf(route);
  const places = useRef(new Map<string, number>());
  const shown = useRef(page);
  useLayoutEffect(() => {
    const element = main.current;
    if (!element || shown.current === page) return;
    shown.current = page;
    element.scrollTop = places.current.get(page) ?? 0;
    if (document.activeElement === null || document.activeElement === document.body) element.focus({ preventScroll: true });
  }, [page]);
  const onScroll = () => {
    if (main.current) places.current.set(shown.current, main.current.scrollTop);
  };
  return { ref: main, onScroll };
}
