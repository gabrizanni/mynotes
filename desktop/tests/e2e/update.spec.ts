/** A newer MyNotes is out: the banner, the dialog that updates and Settings, on Windows (the browser these run in). */
import { expect, test } from "@playwright/test";

import { onSystem } from "../screenshots/scenes";

test.use({ locale: "en-GB" });

test("from the banner to the open installer, with one button", async ({ page }) => {
  await page.goto("/?lang=en&scenario=update&stage=1#/today");
  const banner = page.getByRole("status").filter({ hasText: "MyNotes 0.9.0 is out" });
  await banner.getByRole("button", { name: "Update", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Update to MyNotes 0.9.0" });
  await expect(dialog.getByRole("button", { name: "Download and install" })).toBeFocused();
  await dialog.getByRole("button", { name: "Download and install" }).click();
  await expect(dialog.getByRole("progressbar", { name: "Downloading MyNotes 0.9.0" })).toHaveAttribute("aria-valuetext", "46 / 115 MB");
  await expect(dialog.getByText("if it asks to close MyNotes, accept")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Open it again" })).toBeVisible();
});

test("Later puts it off, also after the window is opened again, until the day after", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-11-26T09:42:00Z") });
  await page.goto("/?lang=it&scenario=update#/today");
  await page.getByRole("button", { name: "Più tardi" }).click();
  await expect(page.getByText("È uscito MyNotes 0.9.0")).toHaveCount(0);
  await page.reload();
  await page.getByRole("link", { name: "Impostazioni" }).or(page.getByRole("button", { name: "Impostazioni" })).first().click();
  await page.getByRole("link", { name: "Generali" }).click();
  const card = page.getByRole("region", { name: "Aggiornamenti" });
  await expect(card.getByText("È uscito MyNotes 0.9.0")).toBeVisible();
  await expect(page.getByRole("button", { name: "Più tardi" })).toHaveCount(0);
  await page.clock.fastForward("25:00:00");
  await expect(page.getByRole("button", { name: "Più tardi" })).toBeVisible();
});

test("on Linux the release page opens in the browser", async ({ page, context }) => {
  await onSystem(page, "linux");
  await context.route("https://github.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>release</title>" }));
  await page.goto("/?lang=en&scenario=update-browser#/today");
  await page.getByRole("button", { name: "Update", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const opened = page.waitForEvent("popup");
  await dialog.getByRole("button", { name: "Open the download page" }).click();
  expect((await opened).url()).toBe("https://github.com/example/mynotes/releases/tag/v0.9.0");
  await expect(dialog.getByText("Download the .deb or the AppImage.")).toBeVisible();
  await expect(dialog.getByText("Quit MyNotes from its tray icon.")).toBeVisible();
});

test("Settings searches by hand, and offers the version it finds", async ({ page }) => {
  await page.goto("/?lang=en&simulate=0#/settings/general");
  const card = page.getByRole("region", { name: "Updates" });
  await card.getByRole("button", { name: "Check for updates" }).click();
  await expect(card.getByText("You have the latest version.")).toBeVisible();
  await expect(card.getByRole("switch", { name: "Tell me when a new version is out" })).toBeChecked();

  await page.goto("/?lang=en&scenario=update&simulate=0#/settings/general");
  await card.getByRole("button", { name: "Update", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Update to MyNotes 0.9.0" })).toBeInViewport();
});

// Under 824 px the assistant hides the page: the steps must still be seen when the installer opens.
test("closed while downloading, the dialog comes back over the assistant in a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 600 });
  await page.goto("/?lang=en&scenario=update&stage=1#/today");
  await page.getByRole("button", { name: "Update", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Update to MyNotes 0.9.0" });
  await dialog.getByRole("button", { name: "Download and install" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+j");
  await expect(page.getByRole("complementary", { name: "AI assistant" })).toBeVisible();
  await expect(dialog.getByText("if it asks to close MyNotes, accept")).toBeVisible();
  await expect(dialog).toBeInViewport();
});
