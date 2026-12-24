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
    await user.type(field(/^Anything else/), " And tables.");
    await elsewhere({ name: "Statistics II" });
    await hear();
    expect(field(/^Anything else/).value).toBe("Exercises matter more than proofs. And tables.");
    expect(field(/^Course name/).value).toBe("Statistics II"); // Not touched here: the new name shows.
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
  });

  it("keeps what is being typed while the rest of the page updates", async () => {
    const { app, user } = await openProfile();
    await user.type(field(/^Anything else/), " And tables.");
    await act(() => app.actions.capture.refresh());
    expect(field(/^Anything else/).value).toMatch(/And tables\.$/);
  });

  it("does not undo a change made elsewhere: says so, keeps the text, and saves on top", async () => {
    const { user, elsewhere, stored, toasts } = await openProfile();
    await user.type(field(/^Anything else/), " And tables.");
    await elsewhere({ name: "Statistics II" });
    await user.click(save());
    expect(await screen.findByText(/^This course changed somewhere else\. What you typed is still here, not saved yet/)).toBeTruthy();
    expect((await stored())?.context).toBe("Exercises matter more than proofs.");
    expect(field(/^Anything else/).value).toBe("Exercises matter more than proofs. And tables.");
    expect(toasts()).toEqual([]);

    await user.click(save());
    await waitFor(() => expect(toasts()).toEqual(["Profile saved."]));
    expect(await stored()).toMatchObject({ name: "Statistics II", context: "Exercises matter more than proofs. And tables." });
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect(save()).toHaveProperty("disabled", true);
  });

  it("names an answer changed in both places and can take the other one", async () => {
    const { user, elsewhere, hear } = await openProfile();
    await user.clear(field(/^Course name/));
    await user.type(field(/^Course name/), "Stats");
    await user.type(field(/^Anything else/), " And tables.");
    await elsewhere({ name: "Statistics II" });
    await hear();
    expect(screen.getByText(/Changed there too: Course name\. Saving keeps your version\./)).toBeTruthy();
    expect(field(/^Course name/).value).toBe("Stats");
    await user.click(screen.getByRole("button", { name: "Use the other version" }));
    expect(field(/^Course name/).value).toBe("Statistics II");
    expect(field(/^Anything else/).value).toMatch(/And tables\.$/);
    expect(screen.queryByText(/Changed there too/)).toBeNull();
  });
});

describe("the Generate sheet", () => {
  it("does not save the review choice over a course changed elsewhere", async () => {
    const { user, elsewhere, stored, toasts } = await open(<GenerateSheet open onClose={vi.fn()} courseCode="STAT" lectureIds={["STAT-L07"]} initialJobId={null} />);
    const review = await screen.findByRole("switch", { name: /^Review before updating Word/ });
    await elsewhere({ name: "Statistics II" });
    await user.click(review);
    await waitFor(() => expect(toasts()).toEqual(["This course changed somewhere else, so your choice wasn't saved. Check it and choose again."]));
    expect(review.getAttribute("aria-checked")).toBe("false");
    expect(await stored()).toMatchObject({ name: "Statistics II", publication: { mode: "automatic" } });

    await user.click(review);
    await waitFor(async () => expect(await stored()).toMatchObject({ name: "Statistics II", publication: { mode: "review" } }));
    expect(review.getAttribute("aria-checked")).toBe("true");
  });

  it("waits for one choice to be saved before it takes the next", async () => {
    const { app, call, user, stored } = await open(<GenerateSheet open onClose={vi.fn()} courseCode="STAT" lectureIds={["STAT-L07"]} initialJobId={null} />);
    const review = await screen.findByRole<HTMLButtonElement>("switch", { name: /^Review before updating Word/ });
    const read = app.actions.config.refresh;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(app.actions.config, "refresh").mockImplementationOnce(() => held.then(read));
    await user.click(review);
    // Until the new revision is read, a second save would clash with this one.
    await waitFor(async () => expect(await stored()).toMatchObject({ publication: { mode: "review" } }));
    expect(review.disabled).toBe(true);
    await user.click(review);
    expect(call.mock.calls.filter(([method]) => method === "course.edit")).toHaveLength(1);
    act(release);
    await waitFor(() => expect(review.disabled).toBe(false));
    await user.click(review);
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
