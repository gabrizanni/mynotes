import { useState } from "react";

import { Banner } from "../../components";
import { useI18n } from "../../i18n";
import type { CaptureSource } from "../../rpc";
import { useActions, useAppState } from "../../state";
import { PlacedError } from "../PlacedError";
import { usePlacedError } from "../usePlacedError";
import { useWhy } from "../useWhy";
import { calendarQuestions } from "./titles";

/** A calendar connected before MyNotes told lessons from the rest records it all: the student says whether that is right, with one click. */
export function EverythingQuestion({ source, events }: { source: CaptureSource; events: number }) {
  const { t } = useI18n();
  const words = t.calendar.titles;
  const actions = useActions();
  const why = useWhy();
  const [busy, setBusy] = useState(false);
  const [failed, place] = usePlacedError();
  const choose = async (mode: "courses" | "all_timed") => {
    if (busy) return;
    place(null);
    setBusy(true);
    const result = await actions.capture.setImportMode(source.sourceID, mode);
    setBusy(false);
    if (result.ok) actions.ui.toast({ message: words.modeSaved, tone: "success" });
    else place(why(result, words.modeFailed));
  };
  return (
    <>
      <Banner tone="warning" action={{ label: words.everythingNo, onSelect: () => void choose("courses") }} other={{ label: words.everythingYes, onSelect: () => void choose("all_timed") }}>
        {words.everything(events, source.label)}
      </Banner>
      <PlacedError>{failed}</PlacedError>
    </>
  );
}

/** What the calendars still ask, on the pages that show what is recorded. */
export function CalendarQuestions({ now }: { now: Date }) {
  const { t } = useI18n();
  const actions = useActions();
  const dashboard = useAppState((state) => state.capture.dashboard);
  return calendarQuestions(dashboard, now).map((question) =>
    question.kind === "everything" ? (
      <EverythingQuestion key={question.source.sourceID} source={question.source} events={question.events} />
    ) : (
      <Banner key="nothing" tone="warning" action={{ label: t.calendar.titles.nothingAction, onSelect: () => actions.ui.navigate({ name: "settings", section: "calendars" }) }}>
        {t.calendar.titles.nothing}
      </Banner>
    ),
  );
}
