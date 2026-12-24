import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { mockApp } from "../../tests/unit/helpers";
import { ToastRegion } from "../components";
import { I18nProvider, type Lang } from "../i18n";
import { refusalsInEnglish } from "../i18n/engine.en";
import { RpcCode, RpcError, sentenceOf } from "../rpc/errors";
import { StoreProvider, useActions, useAppState } from "../state";
import { ActivityPage } from "./activity/ActivityPage";
import { whyIn } from "./useWhy";

const SAID = "La coda è già in uso da un'altra finestra di MyNotes: riprova tra qualche secondo.";

function Toasts() {
  const { ui } = useActions();
  return <ToastRegion toasts={useAppState((state) => state.ui.toasts)} onDismiss={ui.dismissToast} />;
}

async function pauseRefused(lang: Lang, data: unknown) {
  const { app } = mockApp("default", {
    answers: {
      "queue.pause": () => {
        throw new RpcError("queue.pause", RpcCode.CliError, SAID, data);
      },
    },
  });
  await app.actions.queue.refresh();
  render(
    <StoreProvider value={app}>
      <I18nProvider lang={lang}>
        <ActivityPage />
        <Toasts />
      </I18nProvider>
    </StoreProvider>,
  );
  await userEvent.setup().click(screen.getAllByRole("button", { name: lang === "it" ? /pausa/i : /pause/i })[0] ?? document.body);
}

describe("why something did not work", () => {
  it("is the engine's own sentence, when it has one ready", async () => {
    await pauseRefused("it", { exitCode: 2, code: "QUEUE_BUSY" });
    expect(await screen.findByText(SAID)).toBeTruthy();
  });

  it("is ours in English, which the engine does not speak", async () => {
    await pauseRefused("en", { exitCode: 2, code: "QUEUE_BUSY" });
    expect(await screen.findByText("That didn't work. Check that MyNotes is running, then try again.")).toBeTruthy();
    expect(screen.queryByText(SAID)).toBeNull();
  });

  it("has the cause in English too, by its code, with the name and the lesson the engine gives", async () => {
    await pauseRefused("en", { exitCode: 2, code: "NO_PERMISSION", names: ["/srv/Statistics"] });
    expect(await screen.findByText(/^MyNotes can't read or write in “\/srv\/Statistics”\./)).toBeTruthy();
    const refused = (code: string, about = {}) => whyIn("en", new RpcError("notes.plan", RpcCode.CliError, SAID, { exitCode: 2, code, ...about }));
    expect(refused("LESSON_REMOVED", { lesson: 7 })).toMatch(/^Lesson 7 was removed from the course\./);
    expect(refused("LESSON_REMOVED")).toMatch(/^This lesson was removed/);
    expect(refused("FILE_GONE", { names: ["Lecture 4.m4a"] })).toMatch(/^“Lecture 4\.m4a” isn't there any more/);
    expect(refused("toString")).toBeNull();
    for (const code of Object.keys(refusalsInEnglish)) expect(refused(code)).not.toMatch(/null|undefined|«|[àèéìòù]/);
  });

  it("never shows words that were not written for the student", () => {
    expect(sentenceOf(new RpcError("queue.pause", RpcCode.CliError, "Course not found: STAT", { exitCode: 2, stdout: "", stderr: "" }))).toBeNull();
    expect(sentenceOf(new Error("boom"))).toBeNull();
    expect(sentenceOf(undefined)).toBeNull();
  });
});
