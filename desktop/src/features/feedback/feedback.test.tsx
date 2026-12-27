/** "Feedback": what leaves is what was shown, only with the button, and nothing in it names the student. */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import schema from "../../../../feedback/lib/schema.json";
import { loadAll, mockApp, type Answers } from "../../../tests/unit/helpers";
import { App } from "../../app/App";
import { I18nProvider } from "../../i18n";
import { recentFailures } from "../../rpc/failures";
import { RpcCode, RpcError } from "../../rpc";
import { StoreProvider } from "../../state";
import { parseRoute } from "../../state/routes";
import { FeedbackDialog } from ".";
import { cleanMessage, emailFits, errorRows, newStamp, screenOf, writeReport } from "./model";

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  delete window.__mynotesErrors;
  window.history.replaceState(null, "", "/");
});

const words = /What happened\?/;
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: words });
const sendButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });

/** The dialog over a page, with everything that asked to leave. */
async function open(answers: Answers = {}, hash = "#/courses/STAT/notes") {
  const sent: string[] = [];
  const { app } = mockApp("default", {
    answers: {
      ...answers,
      "feedback.send": (params) => {
        sent.push((params as { report: string }).report);
        return answers["feedback.send"]?.(params);
      },
    },
  });
  await loadAll(app);
  app.actions.ui.navigate(parseRoute(hash));
  const onClose = vi.fn();
  const view = render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">
        <FeedbackDialog onClose={onClose} />
      </I18nProvider>
    </StoreProvider>,
  );
  // After userEvent.setup(), which puts its own clipboard in the window.
  const user = userEvent.setup();
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  return { app, user, sent, onClose, copied, view };
}

const ready = () => waitFor(() => expect(sendButton().disabled).toBe(false));

describe("the dialog", () => {
  it("sends, copies and shows the same text, and only with the button", async () => {
    const { user, sent, copied } = await open();
    await ready();
    await user.type(box(), "The Word doesn't open: why?");
    await user.type(screen.getByRole("textbox", { name: /Your email/ }), "me@example.org{Enter}");
    expect(sent).toEqual([]);
    await user.click(screen.getByRole("button", { name: "See exactly what is sent" }));
    const shown = screen.getByRole("region", { name: "See exactly what is sent" }).textContent;
    await user.click(screen.getByRole("button", { name: "Copy" }));
    await user.click(sendButton());
    expect(sent).toEqual([shown]);
    expect(copied).toHaveBeenCalledWith(shown);
    const report = JSON.parse(shown) as Record<string, unknown>;
    expect(Object.keys(report)).toEqual(schema.required);
    expect(report).toMatchObject({ kind: "problem", text: "The Word doesn't open: why?", email: "me@example.org", technical: { app: "0.5.3" } });
    expect((await screen.findByText(/^Sent, thank you\./)).textContent).toContain(String(report.id));
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  it("asks the engine for the technical data with the page and the errors, not with what the page is about", async () => {
    window.__mynotesErrors = [{ kind: "error", message: "TypeError: x is not a function", where: "index-B.js:1:2", at: "2026-11-26T09:41:00.123Z" }];
    const asked = vi.fn(() => undefined);
    await open({ "feedback.technical": asked });
    await ready();
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ language: "en", screen: "course/notes" }));
    const [[params]] = asked.mock.calls as unknown as [[{ errors: unknown[] }]];
    expect(params.errors).toContainEqual({ kind: "error", name: "TypeError", code: null, message: "x is not a function", where: "index-B.js:1:2", at: "2026-11-26T09:41:00Z" });
    expect(JSON.stringify(params)).not.toContain("STAT");
  });

  it("sends only the words without the technical data", async () => {
    const { user, sent } = await open({ "feedback.technical": () => new Promise(() => undefined) });
    await user.type(box(), "An idea");
    expect(sendButton().disabled).toBe(true);
    await user.click(screen.getByRole("switch", { name: "Attach technical data" }));
    await user.click(screen.getByRole("radio", { name: "Idea" }));
    await user.click(sendButton());
    expect(JSON.parse(sent[0] ?? "")).toMatchObject({ kind: "idea", text: "An idea", email: null, technical: null });
  });

  it.each([
    ["name the student", () => ({ exitCode: 0, data: { status: "REFUSED", technical: null } }), /Your name, a folder or a course/],
    ["cannot be read", () => { throw new RpcError("feedback.technical", RpcCode.BackendUnavailable, "no engine"); }, /aren't available right now/],
  ])("leaves the technical data here when they %s", async (_name, answer, said) => {
    const { user, sent } = await open({ "feedback.technical": answer });
    expect(await screen.findByText(said)).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Attach technical data" }).getAttribute("aria-checked")).toBe("false");
    await user.type(box(), "It stops");
    await user.click(sendButton());
    expect(JSON.parse(sent[0] ?? "")).toMatchObject({ text: "It stops", technical: null });
  });

  it("needs some words, and an address that is one", async () => {
    const { user, sent } = await open();
    await ready();
    await user.type(screen.getByRole("textbox", { name: /Your email/ }), "me@example");
    await user.click(sendButton());
    expect(screen.getByText("Write something first.")).toBeTruthy();
    expect(screen.getByText(/doesn't look right/)).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it("keeps a report that could not leave, and sends it when the student asks", async () => {
    const waiting = { id: "0123456789abcdef", createdAt: "2026-11-26T09:42:00Z", kind: "problem", text: "It stops", report: "{the report}" };
    let items = [waiting, { ...waiting, id: "aaaaaaaaaaaaaaaa", text: "An older one", report: "{older}" }];
    let online = false;
    const saved = { exitCode: 0, data: { status: "SAVED", id: waiting.id, reason: "OFFLINE" } };
    const { user, copied } = await open({
      "feedback.send": () => saved,
      "feedback.pending": () => ({ exitCode: 0, data: { items } }),
      "feedback.retry": () => {
        if (!online) return saved;
        items = [];
        return undefined;
      },
      "feedback.discard": (params) => {
        items = items.filter((item) => item.id !== (params as { id: string }).id);
        return undefined;
      },
    });
    await ready();
    await user.type(box(), "It stops");
    await user.click(sendButton());
    expect(await screen.findByText(/There's no connection, so your report is saved/)).toBeTruthy();
    const list = await screen.findByRole("region", { name: "2 reports not sent yet" });
    await user.click(within(list).getByRole("button", { name: "Copy It stops" }));
    expect(copied).toHaveBeenLastCalledWith("{the report}");
    await user.click(within(list).getByRole("button", { name: "Delete An older one" }));
    await user.click(within(await screen.findByRole("region", { name: "1 report not sent yet" })).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/no connection/)).toBeTruthy();
    online = true;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Nothing is waiting any more/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: /not sent yet/ })).toBeNull();
  });

  it("keeps the words when the engine refuses, and when the window is closed by mistake", async () => {
    const refuse = () => { throw new RpcError("feedback.send", RpcCode.CliError, "Nei dati tecnici c’è il tuo nome", { code: "FEEDBACK_PRIVATE" }); };
    const { user, view } = await open({ "feedback.send": refuse });
    await ready();
    await user.type(box(), "It stops");
    await user.click(sendButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(/^The technical data have your name/);
    expect(box().value).toBe("It stops");
    view.unmount();
    await open();
    expect(box().value).toBe("It stops");
  });

  it("shows the text to select when nothing can be copied", async () => {
    const { user, copied } = await open();
    copied.mockRejectedValue(new Error("blocked"));
    await user.type(box(), "It stops");
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(screen.getByRole("region", { name: "Text to copy" }).textContent).toContain('"text": "It stops"');
  });
});

describe("the button", () => {
  it.each([
    ["#/today", "Feedback"],
    ["#/settings/diagnostics", "Feedback"],
    ["#/welcome/assistant", "Report a problem or an idea"],
    ["#/courses/new/course", "Report a problem or an idea"],
  ])("is on %s", async (hash, name) => {
    window.history.replaceState(null, "", hash);
    const { app } = mockApp();
    app.actions.ui.setLang("en");
    await loadAll(app);
    app.actions.ui.navigate(parseRoute(hash));
    render(<App app={app} />);
    await userEvent.click(await screen.findByRole("button", { name }));
    expect(screen.getByRole("dialog", { name: "Report a problem or an idea" })).toBeTruthy();
  });
});

describe("the report", () => {
  it("has the shape the engine and the service accept", () => {
    const stamp = newStamp(new Date("2026-11-26T09:42:00.500Z"));
    expect(stamp.id).toMatch(/^[0-9a-f]{16}$/);
    const report = JSON.parse(writeReport({ ...stamp, kind: "idea", text: " Hi \n", email: " ", technical: null })) as unknown;
    expect(report).toEqual({ schema: 1, id: stamp.id, createdAt: "2026-11-26T09:42:00Z", kind: "idea", text: "Hi", email: null, technical: null });
    const rule = new RegExp(schema.properties.email.pattern);
    for (const email of ["me@example.org", "a.b+c@mail.example.org", "me@example", "a@b.c,d@e.f", "me @example.org", '"me"@example.org']) expect(emailFits(email), email).toBe(rule.test(email));
  });

  it("names the page, never the course, the lesson or the search", () => {
    const screens = ["#/courses/STAT/notes", "#/lessons/STAT-L07", "#/library?q=mario&course=STAT", "#/calendar?event=x%3A1", "#/settings/calendars", "#/welcome/sign-in", "#/courses/new/files"].map((hash) => screenOf(parseRoute(hash)));
    expect(screens).toEqual(["course/notes", "lesson", "library", "calendar", "settings/calendars", "welcome/sign-in", "new-course/files"]);
    const rule = new RegExp(schema.properties.technical.properties.screen.pattern);
    expect(screens.filter((screen) => !rule.test(screen))).toEqual([]);
  });

  it.each([
    ["Cannot read properties of undefined (reading 'STAT')", "Cannot read properties of undefined (reading …)"],
    ["undefined is not an object (evaluating 'a.b[\"Law\"]')", "undefined is not an object (evaluating …)"],
    ["Can't find variable: foo", "Can't find variable: foo"],
    ["Unexpected token 'M', \"Mario said\"... is not valid JSON", "Unexpected token …, …... is not valid JSON"],
    ["cut in the middle \"Mario said", "cut in the middle …"],
    ["it's 'the prof's word' here", "it's … here"],
    [`no ${["", "home", "mario rossi", "x"].join("/")}`, "no ~/x"],
    ["at https://cal.example.org/private-abc", "at https://cal.example.org/…"],
    ["'all'", "…"],
    ["", null],
  ])("cleans %s", (message, clean) => expect(cleanMessage(message)).toBe(clean));

  it("keeps the message only of the browser's own errors", () => {
    const at = "2026-11-26T09:42:00.500Z";
    const rows = errorRows(
      [
        { kind: "rejection", message: "Error: the lesson on ethics", at },
        { kind: "rejection", message: "Mario: said something", at },
        { kind: "render", message: "a string about ethics", at },
        { kind: "error", message: "RpcError: Non trovo Diritto", where: "index-B.js:1:2", at },
      ],
      [{ method: "notes.plan", code: "AGENT_NOT_CHOSEN", at: "2026-11-26T09:00:00.000Z" }],
    );
    expect(rows.map(({ kind, name, code, message }) => [kind, name, code, message])).toEqual([
      ["call", "notes.plan", "AGENT_NOT_CHOSEN", null],
      ["rejection", "Error", null, null],
      ["rejection", "Error", null, null],
      ["render", "Error", null, null],
      ["error", "RpcError", null, null],
    ]);
    const { properties } = schema.properties.technical.properties.errors.items;
    expect(rows.every((row) => Object.keys(row).join() === Object.keys(properties).join())).toBe(true);
  });

  it("remembers the calls that failed by method and code alone", async () => {
    const { rpc } = mockApp("default", { answers: { "notes.plan": () => { throw new RpcError("notes.plan", RpcCode.CliError, "Non trovo «Diritto»", { code: "COURSE_NOT_FOUND", names: ["Diritto"] }); } } });
    await rpc.call("notes.plan", { course: "LAW" }).catch(() => undefined);
    const last = recentFailures.at(-1);
    expect(last).toMatchObject({ method: "notes.plan", code: "COURSE_NOT_FOUND" });
    expect(JSON.stringify(last)).not.toMatch(/Diritto|LAW/);
  });
});
