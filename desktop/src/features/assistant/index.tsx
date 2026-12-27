import { useEffect, useMemo } from "react";

import { AssistantDock } from "../../components";
import { useT } from "../../i18n";
import type { Messages } from "../../i18n";
import { roleProvider } from "../../rpc/courses";
import { lectureIdOfLesson } from "../../rpc/lessons";
import { shallowEqual, useActions, useAppState } from "../../state";
import type { Route } from "../../state/routes";
import { courseNameOf, registryLesson, type LessonInput } from "../lesson/model";
import { useAgentNote } from "./agentNote";
import { Conversation } from "./Conversation";
import { answersOnly, isBusy, isRestricted, pageContext, providerInfo, type ErrorFix, type Turn } from "./model";
import { useAssistantStore } from "./store";

export { openAssistantWith, useOpenAssistant } from "./handoff";

/** The page as the student calls it: a course by its name, never by its code. */
function contextLabel(route: Route, t: Messages, names: Pick<LessonInput, "config" | "dashboard">): string {
  switch (route.name) {
    case "today":
      return t.nav.today;
    case "calendar":
      return t.nav.calendar;
    case "courses":
      return t.nav.courses;
    case "new-course":
      return t.courses.addCourse;
    case "course":
      return courseNameOf(route.code, names);
    case "library":
      return t.nav.library;
    case "activity":
      return t.nav.activity;
    case "lesson":
      return /^(.+)-L0*(\d+)$/.exec(route.id)?.slice(1).reduce((course, number) => t.common.courseLesson(courseNameOf(course, names), Number(number))) ?? route.id;
    case "settings":
      return t.settings.sections[route.section];
    case "welcome":
      return t.onboarding.steps[route.step];
    case "gallery":
      return t.gallery.title;
  }
}

/** Open tool rows from the URL (`?assistantTools=toolu_1`), for screenshots of an expanded row. */
function openToolsFromUrl(): string[] {
  if (typeof window === "undefined") return [];
  return (new URLSearchParams(window.location.search).get("assistantTools") ?? "").split(",").filter(Boolean);
}

/** The connected assistant panel: streams `assistant.*` from `mynotes serve`. */
export function AssistantPanel() {
  const t = useT();
  const { ui, assistant } = useActions();
  const page = useAppState((state) => state.ui.route);
  const library = useAppState((state) => state.library.library);
  const names = useAppState((state) => ({ config: state.config.config, dashboard: state.capture.dashboard }), shallowEqual);
  // A lesson's page may go by the registry's id: the agent knows lessons by course and number.
  const lesson = page.name === "lesson" ? registryLesson(page.id, library) : null;
  const lectureId = lesson && lectureIdOfLesson(lesson);
  const route: Route = lectureId ? { name: "lesson", id: lectureId } : page;
  const draft = useAppState((state) => state.assistant.draft);
  const chosen = useAppState((state) => roleProvider(state.config.config, "chat"));
  const { store, view } = useAssistantStore();
  const openTools = useMemo(openToolsFromUrl, []);

  useEffect(() => {
    void store.restore();
  }, [store]);

  const label = lesson && !lectureId ? lesson.title : contextLabel(route, t, names);
  const context = pageContext(route, label);
  const conversation = view.status === "ready" ? view.conversation : null;
  const provider = providerInfo(conversation?.provider ?? chosen);
  const noteKind = answersOnly(conversation, chosen) ? "answersOnly" : isRestricted(conversation, chosen) ? null : "unrestricted";
  const note = useAgentNote(provider.name, noteKind);
  const busy = isBusy(view);
  const { study, act } = t.assistant.prompts[route.name === "lesson" || route.name === "course" ? route.name : "other"];

  const send = (text: string) => {
    assistant.setDraft("");
    void store.send(text, context);
  };
  const fix = (kind: ErrorFix, turn: Turn) => {
    if (kind === "retry") void store.send(turn.message, context);
    if (kind === "signIn" || kind === "settings") ui.navigate({ name: "settings", section: "assistant" });
  };

  return (
    <AssistantDock
      context={label}
      assistantName={provider.name}
      company={provider.company}
      note={note}
      warning={noteKind === "unrestricted" ? t.assistant.faintWarning(provider.name) : undefined}
      draft={draft}
      onDraftChange={assistant.setDraft}
      onClose={() => ui.setAssistantOpen(false)}
      onSend={send}
      onStop={() => void store.stop().then((stopped) => !stopped && ui.toast({ message: t.assistant.stopFailed, tone: "danger" }))}
      onNewConversation={() => store.reset()}
      busy={busy}
      prompts={answersOnly(conversation, chosen) ? study : [...study, ...act]}
      status={view.status === "restoring" ? t.assistant.restoring : undefined}
      conversation={conversation ? <Conversation turns={conversation.turns} provider={provider} onFix={fix} openTools={openTools} /> : null}
    />
  );
}
