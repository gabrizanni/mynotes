import { useEffect } from "react";

import { applyTheme, storeTheme } from "../design/theme";
import { GalleryPage } from "../features/gallery";
import { NewCourseWindow, OnboardingWindow, useOnboardingLaunch } from "../features/onboarding";
import { detectLang, I18nProvider } from "../i18n";
import { storeLang } from "../i18n/lang";
import { isTauriRuntime } from "../rpc/transports/tauri";
import { StoreProvider, useAppState, type AppStore } from "../state";
import { BackendFailure } from "./BackendFailure";
import { shownFailure } from "./backendFailureModel";
import { EngineUpdate } from "./EngineUpdate";
import { Shell } from "./Shell";
import { useBackendStatus } from "./useBackendStatus";
import { WorkspaceTrouble } from "./WorkspaceTrouble";

function Themed() {
  const theme = useAppState((state) => state.ui.theme);
  const lang = useAppState((state) => state.ui.lang);
  const gallery = useAppState((state) => state.ui.route.name === "gallery");
  // onboarding: full window without sidebar; first launch resumes it.
  const route = useAppState((state) => state.ui.route);
  useOnboardingLaunch();
  const backendStatus = useBackendStatus();
  useEffect(() => {
    applyTheme(document.documentElement, theme);
    try {
      storeTheme(window.localStorage, theme);
    } catch {
      // Storage blocked (private window): the choice lasts for this session only.
    }
  }, [theme]);
  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      storeLang(window.localStorage, lang, detectLang(navigator.languages));
    } catch {
      // Storage blocked (private window): the choice lasts for this session only.
    }
    if (isTauriRuntime()) {
      void import("../rpc/native")
        .then((native) => native.setNativeLanguage(lang))
        .catch(() => undefined); // The tray keeps its English words.
    }
  }, [lang]);
  // A supervisor that gave up (crash loop, protocol mismatch) replaces every page: no call works.
  const failure = shownFailure(backendStatus);
  const page = failure ? (
    failure.code === "ENGINE_OUTDATED" ? <EngineUpdate /> : <BackendFailure status={failure} />
  ) : gallery ? (
    <GalleryPage />
  ) : route.name === "welcome" ? (
    <OnboardingWindow route={route} />
  ) : route.name === "new-course" ? (
    <NewCourseWindow route={route} />
  ) : (
    <Shell />
  );
  return (
    <I18nProvider lang={lang}>
      {page}
      {!failure && !gallery && <WorkspaceTrouble />}
    </I18nProvider>
  );
}

export function App({ app }: { app: AppStore }) {
  return (
    <StoreProvider value={app}>
      <Themed />
    </StoreProvider>
  );
}
