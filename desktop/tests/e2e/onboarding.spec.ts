import { expect, test, type Page } from "@playwright/test";

import { markStep, type OnboardingRecord } from "../../src/features/onboarding/model";
import { STORAGE_KEY } from "../../src/features/onboarding/storage";
import { pressRecordShortcut, through } from "../screenshots/onboarding.scenes";

test.use({ locale: "en-GB" });

async function seed(page: Page, record: OnboardingRecord | null) {
  await page.addInitScript(
    ([key, value]) => {
      if (value) window.localStorage.setItem(key, value);
      else window.localStorage.removeItem(key);
    },
    [STORAGE_KEY, record ? JSON.stringify(record) : ""] as const,
  );
}

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

test("first launch walks all 14 steps, drafts answers and saves them once setup finishes", async ({ page }) => {
  test.setTimeout(60_000);
  await page.clock.install({ time: new Date("2026-11-26T09:00:00Z") });
  await seed(page, null);
  await page.goto("/?lang=en&scenario=first-run#/today");

  // Launch rule: an unfinished install opens the first step.
  await expect(heading(page, "Your lectures, turned into study notes.")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Setup progress" })).toContainText("Your course");
  await page.getByRole("button", { name: "Get started" }).click();

  await expect(heading(page, "Choose your AI assistant")).toBeVisible();
  await page.getByRole("radio", { name: /Claude Code/ }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("button", { name: /Setting up/ })).toBeVisible();

  await expect(heading(page, "Sign in to Claude Code")).toBeVisible();
  // Nothing can answer about the sign-in yet: the last page takes it up again.
  await expect(page.getByText(/still installing: you can go on/)).toBeVisible();
  await page.getByRole("button", { name: "Go on" }).click();

  await expect(heading(page, "What stays on this computer")).toBeVisible();
  await page.getByRole("button", { name: "I understand" }).click();

  await expect(heading(page, "What do you study?")).toBeVisible();
  await page.getByRole("button", { name: "Skip", exact: true }).click();

  await expect(heading(page, "Add your first course")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Add a name to continue.");
  await page.getByLabel("Course name").fill("Statistics");
  await page.getByLabel("What is the course like?").fill("Exercises count more than proofs.");
  // The exam comes last, and only for who wants it.
  await expect(page.getByRole("textbox", { name: "Exam format" })).toBeHidden();
  await page.getByRole("button", { name: "Add hard topics and exam" }).click();
  await page.getByRole("textbox", { name: "Exam format" }).fill("Written");
  await page.getByLabel("Course name").press("Enter");

  await expect(heading(page, "How should your notes read?")).toBeVisible();
  await page.getByRole("radio", { name: "Lists" }).click();
  await expect(page.getByRole("figure", { name: "Live preview" })).toContainText("Standard error");
  await page.getByLabel("In your own words").fill("Short sentences.");
  await page.getByRole("button", { name: "Use this style" }).click();

  // Faster than the download: the folder step waits, with a live checklist.
  await expect(heading(page, "Almost there")).toBeVisible();
  await expect(page.getByText("Save Statistics")).toBeVisible();
  await page.clock.fastForward(120_000);

  await expect(heading(page, "Where are your course files?")).toBeVisible();
  await expect(page.getByRole("button", { name: /Setup done/ })).toBeVisible();
  const saved = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}") as OnboardingRecord, STORAGE_KEY);
  expect(saved.courseCode).toBeTruthy();
  expect(Object.keys(saved.saved).sort()).toEqual(["course", "language", "profile"]);

  await page.getByRole("button", { name: "Choose folder" }).click();
  await expect(page.getByText("14 slides and PDFs")).toBeVisible();
  // The recordings in the folder are proposed, and it says whose they are.
  await expect(page.getByRole("radio", { name: /I already have them in a folder/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("list", { name: "Whose the recordings are" })).toContainText("5 of Statistics");
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  await expect(heading(page, "Where do the notes go?")).toBeVisible();
  await page.getByRole("radio", { name: /Let me read them first/ }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  await expect(heading(page, "Add your class schedule")).toBeVisible();
  await page.getByRole("button", { name: "Skip for now" }).click();

  await expect(heading(page, "Let MyNotes hear your lectures")).toBeVisible();
  await page.getByRole("button", { name: "Test microphone" }).click();
  await expect(page.getByRole("timer")).toBeVisible();
  await page.clock.fastForward(61_000);
  await page.clock.fastForward(2_000);
  await expect(page.getByText("Do you hear yourself clearly?")).toBeVisible();
  await page.getByRole("button", { name: "Yes, I hear it" }).click();
  await expect(page.getByText("Play the test before you confirm.")).toBeVisible();
  await page.getByRole("button", { name: "Play test" }).click();
  await page.getByRole("button", { name: "Yes, I hear it" }).click();

  await expect(heading(page, "Record scheduled lessons automatically?")).toBeVisible();
  await pressRecordShortcut(page);
  await expect(page.getByText("Shortcut works.")).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();

  await expect(heading(page, "Make your first notes")).toBeVisible();
  await page.getByRole("button", { name: "Finish" }).click();

  await expect(heading(page, "You're ready.")).toBeVisible();
  const summary = page.getByRole("region", { name: "Summary" });
  await expect(summary.getByRole("listitem").filter({ hasText: "Course files" })).toContainText("Done");
  await expect(summary.getByRole("listitem").filter({ hasText: "Class schedule" })).toContainText("Finish later");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(heading(page, "Sign in to Claude Code")).toBeVisible();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.clock.fastForward(5000);
  await expect(page.getByText("You're signed in to Claude Code.")).toBeVisible();
  await page.clock.fastForward(1000);
  await expect(heading(page, "You're ready.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Open MyNotes" }).click();
  await expect(heading(page, "Today")).toBeVisible();
});

test("launch resumes at the first incomplete required step", async ({ page }) => {
  let record = through("course", "en", { course: null, style: null });
  record = markStep(record, "sign-in", "skipped");
  await seed(page, record);
  await page.goto("/?lang=en&scenario=first-run&simulate=0#/today");
  await expect(heading(page, "Add your first course")).toBeVisible();
  await expect(page).toHaveURL(/#\/welcome\/course$/);
});

/** Product of the opacities of an element and its ancestors: what the eye actually gets. */
const visibleOpacity = (element: Element) => {
  let value = 1;
  for (let node: Element | null = element; node; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
  return value;
};

test("the first step is readable even when CSS animations never advance", async ({ page }) => {
  // WebKitGTK under Xvfb (the real-app smoke) can leave animations at their first frame.
  await page.addInitScript(() => {
    const style = document.createElement("style");
    style.textContent = "*, *::before, *::after { animation-play-state: paused !important; }";
    document.documentElement.appendChild(style);
  });
  await seed(page, null);
  await page.goto("/?lang=en&scenario=first-run#/today");
  const title = heading(page, "Your lectures, turned into study notes.");
  await expect(title).toBeAttached();
  expect(await title.evaluate(visibleOpacity)).toBe(1);
  expect(await page.evaluate(() => document.body.innerText.trim().length)).toBeGreaterThan(40);
});

test("an installed MyNotes opens Today, not onboarding", async ({ page }) => {
  await seed(page, null);
  await page.goto("/?lang=en&simulate=0#/today");
  await expect(heading(page, "Today")).toBeVisible();
});

test("Enter runs the primary action and Esc goes back", async ({ page }) => {
  await seed(page, null);
  await page.goto("/?lang=en&scenario=first-run&simulate=0#/welcome/language");
  // Focus lands on the heading once the step's effects (and key listeners) are in place.
  await expect(heading(page, "Your lectures, turned into study notes.")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Choose your AI assistant")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(heading(page, "Your lectures, turned into study notes.")).toBeVisible();
});

test("the student's own notes and the Word to go on with are chosen by keyboard, each in its page", async ({ page }) => {
  await seed(page, through("files", "en", { folder: { path: "~/Documents/University/Statistics", reviewFirst: false } }));
  await page.goto("/?lang=en&scenario=files-selection&simulate=0#/welcome/files");
  const notes = page.getByRole("radiogroup", { name: "Your own notes from class" });
  await expect(notes.getByRole("radio", { name: "Esercizi svolti.docx" })).toBeVisible();
  await notes.getByRole("radio", { checked: true }).focus();
  await page.keyboard.press("ArrowUp"); // From the first to the last.
  await expect(notes.getByRole("radio", { name: "Esercizi svolti.docx" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  await page.getByRole("radio", { name: /A Word I already have/ }).click();
  const words = page.getByRole("radiogroup", { name: "Which Word do we go on with?" });
  // The file that is already the notes cannot be the Word too: the other one is the only one left.
  await expect(words.getByRole("radio")).toHaveCount(1);
  await expect(words.getByRole("radio", { name: "Appunti personali.docx" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("status")).toContainText("New lessons are added at the end of “Appunti personali.docx”.");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(heading(page, "Add your class schedule")).toBeVisible();
});

test("a public Google calendar link gets one fix: the private iCal address", async ({ page }) => {
  await seed(page, through("schedule", "en"));
  await page.goto("/?lang=en&scenario=schedule-error&simulate=0#/welcome/schedule");
  await page.getByLabel("Calendar link").fill("https://calendar.google.com/calendar/embed?src=classes");
  await page.getByRole("button", { name: "Connect calendar", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Google won't share this calendar publicly.");
  await page.getByRole("button", { name: "Paste your private iCal address" }).click();
  await expect(page.getByRole("radio", { name: "Google Calendar" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("Find your private iCal address")).toBeVisible();
});

test("connecting a calendar waits for its job, then shows what is recorded and what is not", async ({ page }) => {
  await seed(page, through("schedule", "en"));
  await page.goto("/?lang=en#/welcome/schedule");
  await page.getByLabel("Calendar link").fill("https://timetable.example.edu/statistics.ics");
  await page.getByRole("button", { name: "Connect calendar", exact: true }).click();
  // `capture.connect` is a job: the summary appears once `job.finished` carries CONNECTED.
  await expect(page.getByText("Found in your calendar")).toBeVisible();
  const recorded = page.getByRole("list", { name: "Recorded", exact: true });
  const others = page.getByRole("list", { name: "Not recorded" });
  await expect(recorded).toContainText("29 lessons, the next on");
  await expect(others).toContainText("Office hours");
  await others.getByRole("button", { name: "It's a lesson Office hours" }).click();
  await others.getByRole("combobox", { name: "Course" }).selectOption({ index: 1 });
  await others.getByRole("button", { name: "Record the lessons" }).click();
  await expect(recorded).toContainText("Office hours");
  await expect(others).toBeHidden();
  await expect(page.getByRole("button", { name: "Looks right" })).toBeVisible();
  // Taking it out is asked first.
  await page.getByRole("button", { name: "Remove calendar" }).click();
  await page.getByRole("alertdialog", { name: "Remove this calendar?" }).getByRole("button", { name: "Cancel" }).click();
  await expect(recorded).toBeVisible();
});

test("a TXT transcript makes the first notes without a recording", async ({ page }) => {
  await seed(page, through("first-notes", "en"));
  await page.goto("/?lang=en#/welcome/first-notes");
  await page.getByRole("radio", { name: /I have a recording/ }).click();
  await page.locator('input[type="file"]').setInputFiles({ name: "Lesson 1.txt", mimeType: "text/plain", buffer: Buffer.from("Today: sampling.\n") });
  await expect(page.getByText("Lesson 1.txt")).toBeVisible();
  await expect(page.getByText("Ready to use")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Generate" }).click();
  await expect(heading(page, "You're ready.")).toBeVisible();
  await expect(page.getByText("Your first notes are being written.")).toBeVisible();
});

test("Back always works, even from the waiting screen", async ({ page }) => {
  await seed(page, through("files", "en", {}, false));
  await page.goto("/?lang=en&scenario=setup-running&simulate=0#/welcome/files");
  await expect(heading(page, "Almost there")).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(heading(page, "How should your notes read?")).toBeVisible();
});

test("another course goes through the same pages in its own window, and is added once", async ({ page }) => {
  await page.goto("/?lang=en&scenario=workspace#/courses");
  await page.getByRole("button", { name: "Add course" }).click();
  await expect(heading(page, "Add a course")).toBeVisible();
  const steps = page.getByRole("navigation", { name: "Pages of the new course" });
  await expect(steps.locator("[aria-current=step]")).toHaveText("The course");
  await page.getByRole("textbox", { name: "Course name" }).fill("Econometrics");
  await page.getByLabel("What is the course like?").fill("Exercises count more than proofs.");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Use this style" }).click();
  // The page is there once the course is.
  await expect(page.getByRole("button", { name: "Finish later" })).toBeVisible();

  // Closed halfway: it goes on with the files of that course, and there is no way back to add it twice.
  await page.reload();
  await expect(heading(page, "Where are your course files?")).toBeVisible();
  await expect(page.getByRole("button", { name: "Back" })).toHaveCount(0);
});

test("adding another course by keyboard ends on its page", async ({ page }) => {
  await page.goto("/?lang=en&scenario=workspace#/courses/new");
  await page.getByRole("textbox", { name: "Course name" }).fill("Econometrics");
  await page.keyboard.press("Enter");
  await expect(heading(page, "How should your notes read?")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Where are your course files?")).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Your own notes from class" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Where do the notes go?")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Econometrics")).toBeVisible();
  await expect(page.getByText("Econometrics added.")).toBeVisible();
});
