/** Window-level UI: route, language, theme, panels and toasts. */
import type { ThemePreference } from "../../design/theme";
import type { Lang } from "../../i18n/lang";
import { DEFAULT_ROUTE, routeToHash, type Route } from "../routes";
import type { SliceContext } from "../types";

export type ToastTone = "neutral" | "success" | "warning" | "danger";

export interface Toast {
  readonly id: string;
  readonly message: string;
  readonly tone: ToastTone;
  readonly action?: { readonly label: string; readonly run: () => void };
}

export interface UiState {
  readonly route: Route;
  /** The page has changes with a Save button of their own (app/UnsavedChanges). */
  readonly unsaved: boolean;
  /** Where the student was going when those changes stopped them. */
  readonly leaveTo: Route | null;
  readonly lang: Lang;
  readonly theme: ThemePreference;
  readonly assistantOpen: boolean;
  readonly toasts: readonly Toast[];
}

export const uiInitial: UiState = { route: DEFAULT_ROUTE, unsaved: false, leaveTo: null, lang: "en", theme: "system", assistantOpen: false, toasts: [] };

let toastCounter = 0;

/** At most this many at once; an error does not count, because it has its own time to be read. */
const TOASTS = 3;

/** The same words are there once, as the last ones. When there are too many, the oldest leave: never an error. */
function withToast(toasts: readonly Toast[], toast: Toast): Toast[] {
  const others = toasts.filter((other) => other.message !== toast.message);
  const passing = others.filter((other) => other.tone !== "danger");
  const leaving = new Set(passing.slice(0, Math.max(0, passing.length - (TOASTS - 1))));
  return [...others.filter((other) => !leaving.has(other)), toast];
}

export function uiActions(ctx: SliceContext<"ui">) {
  const go = (route: Route) => {
    const { route: here, unsaved } = ctx.get();
    ctx.set(unsaved && routeToHash(route) !== routeToHash(here) ? { leaveTo: route } : { route });
  };
  return {
    /** Update the route in state only; `app/useHashRoute` mirrors it into the URL. */
    navigate: go,
    /** For the end of a slow action: goes on only if the student is still where they started it. */
    navigateFrom: (from: Route, to: Route) => {
      if (routeToHash(ctx.get().route) === routeToHash(from)) go(to);
    },
    /** While `unsaved`, every way out of the page asks first. */
    holdRoute: (unsaved: boolean) => {
      ctx.set({ unsaved, leaveTo: null });
    },
    stay: () => {
      ctx.set({ leaveTo: null });
    },
    leave: (route: Route) => {
      ctx.set({ unsaved: false, leaveTo: null, route });
    },
    setLang: (lang: Lang) => {
      ctx.set({ lang });
    },
    setTheme: (theme: ThemePreference) => {
      ctx.set({ theme });
    },
    setAssistantOpen: (assistantOpen: boolean) => {
      ctx.set({ assistantOpen });
    },
    toggleAssistant: () => {
      ctx.set((state) => ({ assistantOpen: !state.assistantOpen }));
    },
    /** A toast stays 6 s, an error or one with a button 12 s (UX-SPEC §4); returns the id so callers can dismiss early. */
    toast: (toast: Omit<Toast, "id">): string => {
      toastCounter += 1;
      const id = `toast-${toastCounter}`;
      ctx.set((state) => ({ toasts: withToast(state.toasts, { ...toast, id }) }));
      return id;
    },
    dismissToast: (id: string) => {
      ctx.set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
    },
  };
}
