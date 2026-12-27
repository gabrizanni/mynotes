/** A course edited here and elsewhere at once, on the three screens that save one. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadAll, mockApp } from "../../tests/unit/helpers";
import { I18nProvider } from "../i18n";
import { StoreProvider } from "../state";
import { CoursePage } from "./courses";
import { GenerateSheet } from "./lesson";
import { OnboardingWindow } from "./onboarding";
import { DEFAULT_STYLE, EMPTY_RECORD, type OnboardingRecord } from "./onboarding/model";
import { saveRecord } from "./onboarding/storage";

const NOW = "2026-11-26T09:42:00Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

async function open(ui: React.ReactNode) {
  const { app, rpc } = mockApp("generate", { now: new Date(NOW) });
  await loadAll(app);
  const call = vi.spyOn(rpc, "call");
  render(
    <StoreProvider value={app}>
      <I18nProvider lang="en">{ui}</I18nProvider>
    </StoreProvider>,
  );
  const stored = async () => {
    const { data } = await rpc.call("config.get");
    return data.courses?.find((course) => course.code === "STAT");
  };
  /** Another window saves its own fields; this one hears of it only when it reads again. */
  const elsewhere = (course: Record<string, unknown>) => rpc.call("course.edit", { code: "STAT", course });
  const hear = () => act(() => app.actions.config.refresh());
  const toasts = () => app.store.getState().ui.toasts.map((toast) => toast.message);
  return { app, call, stored, elsewhere, hear, toasts, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
}

describe("the course profile", () => {
  const openProfile = () => open(<CoursePage route={{ name: "course", code: "STAT", tab: "profile" }} />);
  const field = (label: RegExp) => screen.getByLabelText<HTMLInputElement>(label);
  const save = () => screen.getByRole("button", { name: "Save profile" });

  it("keeps what is being typed when the settings are read again", async () => {
    const { user, hear, elsewhere } = await openProfile();
    await user.type(field(/^What is the course like/), " And tables.");
    await elsewhere({ assessment: "Oral exam" });
    await hear();
    expect(field(/^What is the course like/).value).toBe("Exercises matter more than proofs. And tables.");
    expect(field(/^Exam format/).value).toBe("Oral exam"); // Not touched here: the new answer shows.
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
  });

  it("keeps what is being typed while the rest of the page updates", async () => {
    const { app, user } = await openProfile();
    await user.type(field(/^What is the course like/), " And tables.");
    await act(() => app.actions.capture.refresh());
    expect(field(/^What is the course like/).value).toMatch(/And tables\.$/);
  });

  it("does not undo a change made elsewhere: says so, keeps the text, and saves on top", async () => {
    const { user, elsewhere, stored, toasts } = await openProfile();
    await user.type(field(/^What is the course like/), " And tables.");
    await elsewhere({ name: "Statistics II" });
    await user.click(save());
    expect(await screen.findByText(/^This course changed somewhere else\. What you typed is still here, not saved yet/)).toBeTruthy();
    expect((await stored())?.context).toBe("Exercises matter more than proofs.");
    expect(field(/^What is the course like/).value).toBe("Exercises matter more than proofs. And tables.");
    expect(toasts()).toEqual([]);

    await user.click(save());
    await waitFor(() => expect(toasts()).toEqual(["Profile saved."]));
    expect(await stored()).toMatchObject({ name: "Statistics II", context: "Exercises matter more than proofs. And tables." });
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect(save()).toHaveProperty("disabled", true);
  });

  it("names an answer changed in both places and can take the other one", async () => {
    const { user, elsewhere, hear } = await openProfile();
    await user.clear(field(/^Exam format/));
    await user.type(field(/^Exam format/), "Written");
    await user.type(field(/^What is the course like/), " And tables.");
    await elsewhere({ assessment: "Oral exam" });
    await hear();
    expect(screen.getByText(/Changed there too: Exam format\. Saving keeps your version\./)).toBeTruthy();
    expect(field(/^Exam format/).value).toBe("Written");
    await user.click(screen.getByRole("button", { name: "Use the other version" }));
    expect(field(/^Exam format/).value).toBe("Oral exam");
    expect(field(/^What is the course like/).value).toMatch(/And tables\.$/);
    expect(screen.queryByText(/Changed there too/)).toBeNull();
  });
});

describe("the general settings of a course", () => {
  const openGeneral = () => open(<CoursePage route={{ name: "course", code: "STAT", tab: "general" }} />);
  const field = (label: RegExp) => screen.getByLabelText<HTMLInputElement>(label);
  const save = () => screen.getByRole("button", { name: "Save" });

  it("does not undo a change made elsewhere: says so, names it, and saves on top", async () => {
    const { user, elsewhere, stored, toasts } = await openGeneral();
    await user.clear(field(/^Course name/));
    await user.type(field(/^Course name/), "Stats");
    await elsewhere({ name: "Statistics II", context: "Bring a calculator." });
    await user.click(save());
    expect(await screen.findByText(/^This course changed somewhere else\..*Changed there too: Course name\./)).toBeTruthy();
    expect((await stored())?.name).toBe("Statistics II");
    expect(field(/^Course name/).value).toBe("Stats");
    expect(toasts()).toEqual([]);

    await user.click(save());
    await waitFor(() => expect(toasts()).toContain("Course saved."));
    // Only the name was sent: what the other window wrote stays.
    expect(await stored()).toMatchObject({ name: "Stats", context: "Bring a calculator." });
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
  });
});

describe("the style of a course", () => {
  const openStyle = () => open(<CoursePage route={{ name: "course", code: "STAT", tab: "style" }} />);
  const own = () => screen.findByLabelText<HTMLTextAreaElement>(/^In your own words/);
  const save = () => screen.getByRole("button", { name: "Save style" });
  const words = (course: Record<string, unknown> | undefined) => (course?.preferences as { note_instructions?: Record<string, string> } | undefined)?.note_instructions ?? {};

  it("saves the choices and the student's own words together, and forgets them when emptied", async () => {
    const { user, call, stored, toasts } = await openStyle();
    await user.type(await own(), "- few lists, one example for every idea");
    await user.click(screen.getByRole("radio", { name: "Concise" }));
    await user.click(save());
    await waitFor(() => expect(toasts()).toEqual(["Style saved. The next notes use it."]));
    expect(call.mock.calls.filter(([method]) => method === "course.edit")).toHaveLength(1);
    expect(await stored()).toMatchObject({ style: { writing_style: "concise" } });
    expect(Object.values(words(await stored()))).toContain("- few lists, one example for every idea");
    expect((await own()).value).toBe("- few lists, one example for every idea");
    expect(save()).toHaveProperty("disabled", true);

    await user.clear(await own());
    await user.click(save());
    await waitFor(async () => expect(Object.values(words(await stored())).join("")).not.toContain("few lists"));
    expect((await own()).value).toBe("");
  });

  it("does not undo a change made elsewhere: says so, keeps the text, and saves on top", async () => {
    const { user, elsewhere, stored, toasts } = await openStyle();
    await user.type(await own(), "Few lists.");
    await elsewhere({ name: "Statistics II" });
    await user.click(save());
    expect(await screen.findByText(/^This course changed somewhere else\. What you typed is still here, not saved yet/)).toBeTruthy();
    expect((await own()).value).toBe("Few lists.");
    expect(Object.values(words(await stored()))).not.toContain("Few lists.");
    expect(toasts()).toEqual([]);
    await waitFor(() => expect(save()).toHaveProperty("disabled", false));
    await user.click(save());
    await waitFor(() => expect(toasts()).toEqual(["Style saved. The next notes use it."]));
    expect((await stored())?.name).toBe("Statistics II");
    expect(Object.values(words(await stored()))).toContain("Few lists.");
  });

  it("takes a choice made elsewhere, but not over the one being made here", async () => {
    const { user, elsewhere, hear } = await openStyle();
    await own();
    const chosen = (name: string) => screen.getByRole("radio", { name }).getAttribute("aria-checked");
    await user.click(screen.getByRole("radio", { name: "Concise" }));
    await elsewhere({ style: { writing_style: "detailed", list_density: "bullets" } });
    await hear();
    expect(await screen.findByText(/Changed there too: Detail\. Saving keeps your version\./)).toBeTruthy();
    expect(chosen("Concise")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Use the other version" }));
    expect(chosen("Concise")).toBe("false");
    expect(screen.queryByText(/Changed there too/)).toBeNull();
  });

  it("keeps the student's own words when the choices go back to the default, and says so first", async () => {
    const { user, stored, toasts } = await openStyle();
    await user.type(await own(), "Few lists.");
    await user.click(screen.getByRole("radio", { name: "Concise" }));
    await user.click(save());
    await waitFor(() => expect(toasts()).toEqual(["Style saved. The next notes use it."]));
    await user.click(screen.getByRole("button", { name: /^Reset/ }));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByText(/What you wrote in “In your own words” stays/)).toBeTruthy();
    await user.click(dialog.getAllByRole("button").at(-1) as HTMLElement);
    await waitFor(() => expect(toasts()).toHaveLength(2));
    expect((await own()).value).toBe("Few lists.");
    expect(Object.values(words(await stored()))).toContain("Few lists.");
    // The defaults are read from the engine again.
    await waitFor(() => expect(screen.getByRole("radio", { name: "Concise" }).getAttribute("aria-checked")).toBe("false"));
  });
});

describe.each([
  ["the Generate sheet", () => <GenerateSheet open onClose={vi.fn()} courseCode="STAT" lectureIds={["STAT-L07"]} initialJobId={null} />],
  ["the General settings of the course", () => <CoursePage route={{ name: "course", code: "STAT", tab: "general" }} />],
])("when new notes go in the Word, on %s", (_name, page) => {
  const now = () => screen.findByRole<HTMLInputElement>("radio", { name: /^Add them to the Word right away/ });
  const first = () => screen.findByRole<HTMLInputElement>("radio", { name: /^Let me read them first/ });
  const chosen = (radio: HTMLElement) => (radio instanceof HTMLInputElement ? radio.checked : radio.getAttribute("aria-checked") === "true");

  it("says what each choice does, and never saves over a course changed elsewhere", async () => {
    const { user, elsewhere, stored, toasts } = await open(page());
    expect((await first()).closest("label, button, [role=radio]")?.textContent ?? "").toMatch(/They wait in Today until you approve them/);
    await elsewhere({ name: "Statistics II" });
    await user.click(await first());
    await waitFor(() => expect(toasts()).toEqual(["This course changed somewhere else, so your choice wasn't saved. Check it and choose again."]));
    await waitFor(async () => expect([chosen(await now()), chosen(await first())]).toEqual([true, false]));
    expect(await stored()).toMatchObject({ name: "Statistics II", publication: { mode: "automatic" } });

    await user.click(await first());
    await waitFor(async () => expect(await stored()).toMatchObject({ name: "Statistics II", publication: { mode: "review" } }));
    expect(chosen(await first())).toBe(true);
  });

  it("waits for one choice to be saved before it takes the next", async () => {
    const { app, call, user, stored } = await open(page());
    await first();
    const read = app.actions.config.refresh;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(app.actions.config, "refresh").mockImplementationOnce(() => held.then(read));
    await user.click(await first());
    // Until the new revision is read, a second save would clash with this one.
    await waitFor(async () => expect(await stored()).toMatchObject({ publication: { mode: "review" } }));
    await user.click(await now());
    expect(call.mock.calls.filter(([method]) => method === "course.edit")).toHaveLength(1);
    act(release);
    await waitFor(async () => expect((await now()).matches(":disabled, [aria-disabled=true]")).toBe(false));
    await user.click(await now());
    await waitFor(async () => expect(await stored()).toMatchObject({ publication: { mode: "automatic" } }));
  });
});

describe("onboarding answers", () => {
  it("wait, and say why, when the course changes elsewhere while they are saved", async () => {
    const record: OnboardingRecord = {
      ...EMPTY_RECORD,
      language: "en",
      provider: "claude",
      course: { name: "Econometrics", lectureLanguage: "en", notesLanguage: "en", kind: "quantitative", examFormat: "", examUnknown: false, hardTopics: [], anythingElse: "" },
      style: DEFAULT_STYLE,
      marks: { course: "done", style: "done" },
    };
    saveRecord(window.localStorage, record);
    const { app, rpc } = mockApp("generate", { now: new Date(NOW) });
    await loadAll(app);
    const real = rpc.call.bind(rpc);
    let interfered = false;
    // Another window saves between this one's read of the course and its save.
    vi.spyOn(rpc, "call").mockImplementation((async (method: string, ...rest: unknown[]) => {
      const call = real as (name: string, ...params: unknown[]) => Promise<unknown>;
      if (method === "course.edit" && !interfered) {
        interfered = true;
        await call("course.edit", { code: (rest[0] as { code: string }).code, course: { context: "Bring a calculator." } });
      }
      return call(method, ...rest);
    }));
    const stored = async () => (await real("config.get")).data.courses?.find((course) => course.name === "Econometrics");
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const page = (step: "course" | "files") => (
      <StoreProvider value={app}>
        <I18nProvider lang="en">
          <OnboardingWindow route={{ name: "welcome", step }} />
        </I18nProvider>
      </StoreProvider>
    );
    // The course is added here; then the student goes back to it, in the same window.
    const { rerender } = render(page("files"));
    await waitFor(async () => expect(await stored()).toBeTruthy());
    rerender(page("course"));
    await user.click(await screen.findByRole("button", { name: "Add hard topics and exam" }));
    await user.type(screen.getByRole("textbox", { name: /^Exam format/ }), "Oral exam");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    rerender(page("files"));
    const notice = await screen.findByRole("alert");
    expect(notice.textContent).toMatch(/^Your course changed somewhere else, so your answers didn't save yet\. They're still here/);
    expect((await stored())?.assessment).not.toBe("Oral exam");
    await user.click(within(notice).getByRole("button"));
    await waitFor(async () => expect(await stored()).toMatchObject({ assessment: "Oral exam", context: "Bring a calculator." }));
  });
});
