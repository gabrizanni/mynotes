import { utimesSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

/**
 * Course and lesson flows against the mock. `stage=1` makes each
 * simulated notes stage last about a second, so a whole job runs in a few seconds.
 */
test.use({ locale: "en-GB" });

const sheet = (page: Page) => page.getByRole("dialog", { name: /^Notes for/ });

/** Asked before a request that the subscription pays for. */
const confirmResume = async (page: Page) => {
  const ask = page.getByRole("alertdialog", { name: "Resume these notes?" });
  await expect(ask.getByText(/^Resuming uses one request of your Claude Code subscription/)).toBeVisible();
  await ask.getByRole("button", { name: "Resume" }).click();
};

test("Generate notes walks the stages, then offers Word and Undo", async ({ page }) => {
  await page.goto("/?lang=en&scenario=generate&stage=1#/lessons/STAT-L07");
  await page.getByRole("button", { name: "Generate notes" }).click();
  const dialog = sheet(page);
  await expect(dialog.getByText("Lecture 7 - Hypothesis testing.pdf")).toBeVisible();
  await expect(dialog.getByText(/^Sends the transcript and selected slides to Claude Code, model .+\. It uses one request of your subscription\.$/)).toBeVisible();
  await dialog.getByRole("radio", { name: /Thorough/ }).click();
  await expect(dialog.getByRole("radio", { name: /Thorough/ })).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: "Generate notes" }).click();

  const steps = dialog.getByRole("list", { name: "Notes progress" });
  await expect(steps.locator('[aria-current="step"]')).toHaveText(/Writing notes/, { timeout: 5_000 });
  await expect(dialog.getByText(/%/)).toHaveCount(0);
  await expect(dialog.getByText("Lesson 7 is in the course Word.")).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByRole("button", { name: "Open in Word" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Undo" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  // The sheet has said it: the page shows it too, and no notice repeats it.
  await expect(page.getByRole("region", { name: "Notes" }).getByText(/^Added to the course Word /)).toBeVisible();
  await expect(page.getByRole("region", { name: "Notes" }).getByRole("button", { name: "Open in Word" })).toBeVisible();
  await expect(page.getByText("Lesson 7 is in the course Word.")).toHaveCount(0);
});

test("a lesson that is only recorded is transcribed and written in one job", async ({ page }) => {
  await page.goto("/?lang=en&scenario=to-transcribe&stage=1#/lessons/STAT-L07");
  await page.getByRole("button", { name: "Transcribe and create the notes" }).click();
  const dialog = sheet(page);
  await expect(dialog.getByText(/^The audio is transcribed first, and stays on this computer\. .* It uses one request of your subscription\.$/)).toBeVisible();
  await dialog.getByRole("button", { name: "Transcribe and create the notes" }).click();
  const steps = dialog.getByRole("list", { name: "Notes progress" });
  await expect(steps.locator('[aria-current="step"]')).toHaveText(/Transcribing the audio/, { timeout: 5_000 });
  await dialog.getByRole("button", { name: "Keep working" }).click();
  await expect(page.getByRole("region", { name: "Notes" }).getByText(/^Added to the course Word /)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Transcribe only" })).toHaveCount(0);
});

test("Approve & update Word publishes through a job, then confirms", async ({ page }) => {
  await page.goto("/?lang=en&scenario=approval#/lessons/STAT-L06");
  await page.getByRole("button", { name: "Review notes" }).click();
  const dialog = sheet(page);
  await dialog.getByRole("button", { name: "Open preview" }).click();
  // `notes.publish` is a job (LibreOffice renders Word): the outcome waits for its `job.finished`.
  await dialog.getByRole("button", { name: "Approve & update Word" }).click();
  await expect(dialog.getByRole("status").getByText("Lesson 6 is in the course Word.")).toBeVisible();
  // The sheet says it, and no notice repeats it.
  await expect(page.getByText("Lesson 6 is in the course Word.")).toHaveCount(1);
  await expect(page.getByText("Word couldn't be updated. Close it in Word and try again.")).toHaveCount(0);
});

test("notes the student does not want leave Today, and can still be read, added or written again", async ({ page }) => {
  await page.goto("/?lang=en&scenario=approval&stage=1#/today");
  await page.getByRole("button", { name: "Review notes" }).first().click();
  await sheet(page).getByRole("button", { name: "Don't add them" }).click();
  await expect(page.getByText("Not added to the Word. You'll find them on the lesson's page.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Review notes" })).toHaveCount(0);
  await page.evaluate(() => (window.location.hash = "#/lessons/STAT-L06"));
  const notes = page.getByRole("region", { name: "Notes" });
  await expect(notes.getByText("The notes are ready, but you didn't add them to the Word.")).toBeVisible();
  // Another writing says first what it costs, and starts nothing by itself.
  await notes.getByRole("button", { name: "Write them again…" }).click();
  await expect(sheet(page).getByRole("textbox", { name: /instructions/i })).toBeVisible();
  await sheet(page).getByRole("button", { name: "Write from scratch…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await sheet(page).getByRole("button", { name: "Cancel" }).click();
  await notes.getByRole("button", { name: "Read them again" }).click();
  await sheet(page).getByRole("button", { name: "Open preview" }).click();
  await expect(sheet(page).getByRole("button", { name: "Don't add them" })).toHaveCount(0);
  await sheet(page).getByRole("button", { name: "Approve & update Word" }).click();
  await expect(page.getByText("Lesson 6 is in the course Word.").first()).toBeVisible();
});

test("Resume finishes, for free, a run that needs a closer look", async ({ page }) => {
  await page.goto("/?lang=en&scenario=notes-review&stage=1#/lessons/STAT-L06");
  await page.getByRole("button", { name: "See details" }).click();
  const dialog = sheet(page);
  await expect(dialog.getByText("Resuming costs nothing: the notes are already written.")).toBeVisible();
  // If resuming does not get past it, there are other ways out.
  for (const name of ["Copy details", "Ask the assistant", "Write from scratch…"]) await expect(dialog.getByRole("button", { name })).toBeVisible();
  await dialog.getByRole("button", { name: "Resume" }).click();
  await expect(dialog.getByRole("list", { name: "Notes progress" })).toBeVisible();
  await expect(dialog.getByText("Lesson 6 is in the course Word.")).toBeVisible({ timeout: 10_000 });
});

test("a paused job says why and what resuming costs, then resumes to the end", async ({ page }) => {
  await page.goto("/?lang=en&scenario=notes-quota&stage=1#/lessons/STAT-L06");
  await page.getByRole("button", { name: "See details" }).click();
  const dialog = sheet(page);
  await expect(dialog.getByText("Claude Code's usage limit is reached.")).toBeVisible();
  await expect(dialog.getByText("Nothing has been written yet: resuming uses one request of your subscription.")).toBeVisible();
  await dialog.getByRole("button", { name: "Resume" }).click();
  await confirmResume(page);
  // The list is there while the notes are written, and stays when they are done: no moment to catch.
  await expect(dialog.getByRole("list", { name: "Notes progress" })).toBeVisible();
  await expect(dialog.getByText("Lesson 6 is in the course Word.")).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByRole("list", { name: "Notes progress" })).toBeVisible();
});

test("a source file saved while the browser tests run does not reload the page under test", async ({ page }) => {
  await page.goto("/?lang=en&scenario=notes-quota#/lessons/STAT-L06");
  await page.getByRole("button", { name: "See details" }).click();
  await expect(sheet(page)).toBeVisible();
  const reloaded = page.waitForEvent("load", { timeout: 2_000 }).then(() => true, () => false);
  const source = new URL("../../src/rpc/lessons.ts", import.meta.url);
  utimesSync(source, new Date(), new Date());
  expect(await reloaded).toBe(false);
  await expect(sheet(page)).toBeVisible();
});

test("Stop says what resuming costs, and Resume finishes the same job", async ({ page }) => {
  await page.goto("/?lang=en&scenario=generate&stage=2#/lessons/STAT-L07");
  await page.getByRole("button", { name: "Generate notes" }).click();
  const dialog = sheet(page);
  await dialog.getByRole("button", { name: "Generate notes" }).click();
  await expect(dialog.getByRole("button", { name: "Stop" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Stop" }).click();
  await expect(dialog.getByText("Notes stopped.")).toBeVisible();
  await dialog.getByRole("button", { name: "Resume" }).click();
  await confirmResume(page);
  await expect(dialog.getByText("Lesson 7 is in the course Word.")).toBeVisible({ timeout: 15_000 });
});

test("Keep working closes the sheet and the rail follows the job", async ({ page }) => {
  await page.goto("/?lang=en&scenario=generate&stage=3#/lessons/STAT-L07");
  await page.getByRole("button", { name: "Generate notes" }).click();
  const dialog = sheet(page);
  await dialog.getByRole("button", { name: "Generate notes" }).click();
  await dialog.getByRole("button", { name: "Keep working" }).click();
  await expect(page.getByRole("status").getByText("Notes keep going in the background.")).toBeVisible();
  await page.getByRole("button", { name: "Show progress" }).click();
  await expect(sheet(page).getByRole("list", { name: "Notes progress" })).toBeVisible();
});

test("several lessons go into one notes job from the course", async ({ page }) => {
  await page.goto("/?lang=en&scenario=course&simulate=0#/courses/STAT/lessons");
  for (const n of [4, 5, 6]) await page.getByRole("checkbox", { name: `Select lesson ${n}` }).check();
  await expect(page.getByText("3 lessons selected")).toBeVisible();
  await page.getByRole("button", { name: "Generate notes for 3 lessons" }).click();
  await expect(page.getByRole("dialog", { name: "Notes for Lessons 4–6 · Statistics" })).toBeVisible();
});

test("transcript search counts matches, steps with arrows, and timestamps seek", async ({ page }) => {
  await page.goto("/?lang=en&scenario=generate&simulate=0#/lessons/STAT-L07");
  await expect(page.getByText(/^Good morning\./)).toBeVisible();
  await page.keyboard.press("Control+f");
  const search = page.getByRole("searchbox", { name: "Search transcript" });
  await expect(search).toBeFocused();
  await search.fill("null");
  await expect(page.getByText("1 of 10")).toBeVisible();
  await search.press("ArrowDown");
  await expect(page.getByText("2 of 10")).toBeVisible();
  await search.press("ArrowUp");
  await search.press("ArrowUp");
  await expect(page.getByText("10 of 10")).toBeVisible();
  await page.getByRole("button", { name: "Play from 00:48" }).click();
  await expect(page.getByRole("slider", { name: "Position" })).toHaveValue("48");
});

test("Space plays and pauses, arrows jump 15 seconds", async ({ page }) => {
  await page.goto("/?lang=en&scenario=generate&simulate=0#/lessons/STAT-L07");
  await expect(page.getByRole("heading", { level: 1, name: "Lesson 7" })).toBeVisible();
  await page.locator("body").click({ position: { x: 600, y: 760 } });
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("slider", { name: "Position" })).toHaveValue("30");
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("slider", { name: "Position" })).toHaveValue("15");
  await page.keyboard.press(" ");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.keyboard.press(" ");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
});

test("Undo last update asks first, then confirms", async ({ page }) => {
  await page.goto("/?lang=en&scenario=course&simulate=0#/courses/STAT/notes");
  await page.getByRole("button", { name: "Undo last update" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Undo last update?" });
  await expect(confirm.getByText(/^The Word goes back to how it was before the last update \(Lesson 6\)\. Today's Word stays in History/)).toBeVisible();
  await confirm.getByRole("button", { name: "Undo update" }).click();
  await expect(page.getByRole("status").getByText("Update undone. A safety copy is saved.")).toBeVisible();
});

test("History lists saved copies and restores after a confirmation", async ({ page }) => {
  await page.goto("/?lang=en&scenario=course&simulate=0#/courses/STAT/notes");
  await page.getByRole("button", { name: "History" }).click();
  const drawer = page.getByRole("dialog", { name: "History · Statistics" });
  await expect(drawer.getByText("Before Lesson 6 was added")).toBeVisible();
  await drawer.getByRole("button", { name: /^Restore the copy from Tue 24 Nov/ }).click();
  await page.getByRole("alertdialog", { name: "Restore this copy?" }).getByRole("button", { name: "Restore copy" }).click();
  await expect(page.getByRole("status").getByText("Copy restored. Your previous Word is saved.")).toBeVisible();
});

test("course tabs are links with their own address", async ({ page }) => {
  await page.goto("/?lang=en&scenario=course&simulate=0#/courses");
  await page.getByRole("link", { name: /Statistics/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Statistics" })).toBeVisible();
  // The settings are apart, behind the ⋯ next to the name of the course.
  await page.getByRole("main").getByRole("button", { name: "More for Statistics" }).click();
  await page.getByRole("menuitem", { name: "Course settings" }).click();
  await expect(page).toHaveURL(/#\/courses\/STAT\/general$/);
  const tabs = page.getByRole("navigation", { name: "Statistics settings" });
  await tabs.getByRole("link", { name: "Style" }).click();
  await expect(page).toHaveURL(/#\/courses\/STAT\/style$/);
  await expect(tabs.getByRole("link", { name: "Style" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("radiogroup", { name: "Detail" })).toBeVisible();
  await page.getByRole("link", { name: "Back to the course" }).click();
  await expect(page).toHaveURL(/#\/courses\/STAT\/lessons$/);
});

test("a conflict outcome hands over to the assistant with the message prefilled, unsent", async ({ page }) => {
  await page.goto("/?lang=en&scenario=notes-conflict#/lessons/STAT-L06");
  await page.getByRole("button", { name: "See details" }).click();
  await sheet(page).getByRole("button", { name: "Ask the assistant to merge" }).click();
  await expect(sheet(page)).toBeHidden();
  const message = page.getByRole("textbox", { name: "Message" });
  await expect(message).toHaveValue(/^My edits in the Statistics \(STAT\) course Word overlap the new notes for Lesson 6/);
  await expect(message).toBeFocused();
});
