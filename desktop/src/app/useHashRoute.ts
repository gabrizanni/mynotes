import { useEffect } from "react";

import { parseRoute, routeToHash } from "../state/routes";
import { useActions, useAppState } from "../state";

/** Two-way binding between the URL hash and `ui.route` (back/forward work, links are plain hrefs). */
export function useHashRoute(): void {
  const route = useAppState((state) => state.ui.route);
  const leaveTo = useAppState((state) => state.ui.leaveTo);
  const { ui } = useActions();

  useEffect(() => {
    const onHash = () => ui.navigate(parseRoute(window.location.hash, window.location.pathname));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [ui]);

  useEffect(() => {
    if (window.location.pathname.replace(/\/+$/, "") === "/__gallery") return;
    const hash = routeToHash(route);
    if (window.location.hash === hash) return;
    const url = `${window.location.pathname}${window.location.search}${hash}`;
    // Another search in the library is the same place: Back leaves it, it does not take letters away.
    const same = route.name === "library" && parseRoute(window.location.hash, window.location.pathname).name === "library";
    if (same) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
    // A link followed from a page that holds the student back has changed the URL already.
  }, [route, leaveTo]);
}
