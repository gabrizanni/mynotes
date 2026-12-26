import { expect, test } from "@playwright/test";

test.use({ locale: "en-GB" });

const NOW = new Date("2026-11-26T09:42:00Z");

test("calendar: open a clash, then schedule a lesson", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto("/?lang=en&scenario=workspace&simulate=0#/calendar");
  await page.getByRole("button", { name: /^Diritto commerciale, Lesson 3, .*Time clash/ }).click();
  await expect(page.getByRole("dialog", { name: "Diritto commerciale, details" })).toContainText("Corporate Finance, 09:30–11:00");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Diritto commerciale, details" })).toBeHidden();

  await page.getByRole("button", { name: "Schedule lesson" }).click();
  const dialog = page.getByRole("dialog", { name: "Schedule a lesson" });
  await dialog.getByLabel("Lesson number").fill("9");
  await dialog.getByRole("button", { name: "Schedule lesson" }).click();
  await expect(page.getByRole("status").getByText("Lesson scheduled.")).toBeVisible();

  await page.getByRole("radio", { name: "Month" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "November 2026" })).toBeVisible();
});

test("calendar: a lesson without a course gets a new one, with all those of its name", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto("/?lang=en&scenario=workspace&simulate=0#/calendar");
  await page.getByRole("button", { name: /^Research methods seminar/ }).click();
  const panel = page.getByRole("dialog", { name: "Research methods seminar, details" });
  await panel.getByRole("button", { name: "Add course" }).click();
  await expect(page.getByRole("textbox", { name: /^Course name/ })).toHaveValue("Research methods seminar");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Use this style" }).click();
  await page.getByRole("button", { name: "Finish later" }).click();
  // Back on the calendar, the details are open again beside their lesson, all of them on the screen.
  await expect(panel.getByRole("combobox", { name: "Course" }).locator("option:checked")).toHaveText("Research methods seminar");
  await expect(panel.getByRole("button", { name: "Edit time" })).toBeInViewport({ ratio: 1 });
  await panel.getByRole("button", { name: "Set the course" }).click();
  await expect(page.getByRole("status").getByText("2 lessons added to Research methods seminar.")).toBeVisible();
  await expect(panel).toBeHidden();
  await expect(page.getByRole("button", { name: /^Research methods seminar, .*Records by itself$/ })).not.toHaveAccessibleName(/Needs a course/);
});

test("settings: a word finds the lessons in a calendar, and the assistant proposes the same with a button", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto("/?lang=en&scenario=calendar-mixed&simulate=0#/settings/calendars");
  const main = page.getByRole("main");
  await main.getByRole("searchbox", { name: "Find the lessons by a word in their title" }).fill("erasm");
  await expect(main.getByRole("list", { name: "1 event with “erasm”" })).toContainText("Erasmus meeting");
  await main.getByRole("combobox", { name: "Course" }).selectOption("Corporate Finance");
  await main.getByRole("button", { name: "Record 1 event in Corporate Finance" }).click();
  await expect(page.getByRole("status").getByText("1 event with “erasm” is recorded in Corporate Finance.")).toBeVisible();
  await expect(main.getByRole("list", { name: "Recorded", exact: true })).toContainText("Erasmus meeting");
  await main.getByRole("button", { name: "Remove “erasm” in Corporate Finance" }).click();
  await expect(main.getByRole("list", { name: "Recorded", exact: true })).not.toContainText("Erasmus meeting");

  await page.keyboard.press("ControlOrMeta+j");
  const panel = page.getByRole("complementary", { name: "AI assistant" });
  await expect(panel.getByText("Diritto commerciale")).toHaveCount(2); // What the student wrote, and the button.
  await panel.getByRole("button", { name: "Don't record “Diritto commerciale” (2 events)" }).click();
  await expect(panel.getByText("“Diritto commerciale” isn't recorded. To change it: Settings, Calendars.")).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Don't record/ })).toBeDisabled();
  await expect(main.getByRole("list", { name: "Not recorded", exact: true })).toContainText("Diritto commerciale");
});

test("library: import dropped audio with a destination per file", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto("/?lang=en&scenario=workspace&simulate=0#/library");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import audio or text" }).click();
  await (await chooser).setFiles([
    { name: "Statistics 17 Nov.m4a", mimeType: "audio/mp4", buffer: Buffer.from("demo") },
    { name: "Statistics review session.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("demo") },
  ]);
  const dialog = page.getByRole("dialog", { name: "Import audio or text" });
  await expect(dialog.getByRole("combobox", { name: "Destination for Statistics 17 Nov.m4a" })).toHaveValue("lesson:lesson-7245539bd9bf51de9856f2cd844db590");
  await expect(dialog).toContainText("Already in your library. Skipped.");
  await dialog.getByRole("combobox", { name: "Destination for Statistics review session.mp3" }).selectOption("course:STAT");
  await dialog.getByRole("button", { name: "Import 2 files" }).click();
  await expect(page.getByRole("status").getByText("2 files imported.")).toBeVisible();
});

test("activity: pause, change parallel jobs and resume", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto("/?lang=en&scenario=workspace&simulate=0#/activity");
  await page.getByRole("button", { name: "Pause all" }).click();
  await expect(page.getByText(/^Paused · 0 waiting, 1 finishing/)).toBeVisible();
  await page.getByRole("radio", { name: "3" }).click();
  await expect(page.getByRole("radio", { name: "3" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "Resume all" }).click();
  await expect(page.getByText(/^Paused ·/)).toBeHidden();
});

test("settings: sections, a fix button, and a copied report without home folders", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.clock.setFixedTime(NOW);
  await page.goto("/?lang=en&scenario=workspace&simulate=0#/settings/assistant");
  await expect(page.getByRole("heading", { level: 2, name: "AI assistant" })).toBeVisible();
  await page.getByRole("link", { name: "Check setup" }).click();
  await expect(page.getByText("MyNotes hasn't tried to make a Word file on this computer yet.")).toBeVisible();
  await page.getByRole("button", { name: "Copy report" }).click();
  await expect(page.getByRole("status").getByText("Report copied. Paste it where you ask for help.")).toBeVisible();
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain('"version"');
  expect(report).not.toMatch(/\/home\/[^~]/);
});

test("palette: primary modifier finds a course's notes and opens settings", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto("/?lang=en&simulate=0#/today");
  // Wait for the data, like a student would: shortcuts attach once the window is up.
  await expect(page.getByRole("heading", { level: 2, name: "Needs you" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Type a command or a course" }).fill("micro");
  await expect(page.getByRole("option", { name: "Open course Word · Microeconomics" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox")).toBeHidden();
  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
});
