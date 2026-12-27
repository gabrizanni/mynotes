/**
 * Every page with the assistant open, in the windows students have: nothing leaves its box, nothing is
 * under the panel. With enlarged text (⌘/Ctrl +) the window has fewer CSS pixels, as in the app's webview.
 */
import { expect, test, type Page } from "@playwright/test";

const SETTINGS = ["assistant", "transcription", "recording", "calendars", "general", "profile", "diagnostics"];
const PAGES: ReadonlyArray<readonly [hash: string, scenario: string]> = [
  ["#/today", "workspace"],
  ["#/calendar", "workspace"],
  ["#/calendar?view=month", "workspace"],
  ["#/settings/calendars", "calendar-mixed"], // With what the assistant proposes for it.
  ["#/courses", "course"],
  ...["lessons", "notes", "general", "style", "profile", "files"].map((tab) => [`#/courses/STAT/${tab}`, "course"] as const),
  ["#/library", "workspace"],
  ["#/activity", "workspace"],
  ["#/activity", "transcribing"],
  ["#/lessons/STAT-L06", "course"],
  ["#/lessons/STAT-L07", "course"],
  ...SETTINGS.map((section) => [`#/settings/${section}`, "workspace"] as const),
];
const TIME = new Date("2026-11-26T09:42:00Z");

/** The scroll bars nobody needs, always in sight on Windows: around the whole window, or for a pixel or two. */
function idleBars(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const { scrollHeight, clientHeight } = document.documentElement;
    const found = scrollHeight > clientHeight ? [`the window itself scrolls: ${scrollHeight} in ${clientHeight}`] : [];
    for (const element of document.querySelectorAll("body *")) {
      const more = element.scrollHeight - element.clientHeight;
      if (more > 0 && more < 4 && /auto|scroll/.test(getComputedStyle(element).overflowY)) found.push(`${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""} scrolls by ${more}px`);
    }
    return found;
  });
}

/** What sticks out of the page, or out of a box of its own, as `tag.class "words" +12px`. */
function sticksOut(page: Page, name: string): Promise<string[]> {
  return page.getByRole(name === "page" ? "main" : "complementary", name === "page" ? {} : { name: "Assistente AI" }).evaluate((root) => {
    const found: string[] = [];
    const seen = (element: Element) => {
      const style = getComputedStyle(element);
      return element.checkVisibility() && style.visibility === "visible" && style.clipPath === "none" && !element.closest(".visually-hidden, [hidden]");
    };
    const words = (element: Element, by: number) => `${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""} "${(element.textContent ?? "").trim().slice(0, 40)}" +${Math.round(by)}px`;
    const outer = root.getBoundingClientRect();
    for (const element of root.querySelectorAll("*")) {
      const box = element.getBoundingClientRect();
      // A row that scrolls sideways hides what the student does not know is there.
      if (seen(element) && /auto|scroll/.test(getComputedStyle(element).overflowX) && element.scrollWidth > element.clientWidth + 1) found.push(`${words(element, element.scrollWidth - element.clientWidth)} to scroll sideways`);
      if (!seen(element) || (element.tagName !== "svg" && element.closest("svg"))) continue;
      if (element.tagName === "svg" && box.width < 8) {
        found.push(words(element.parentElement ?? element, 0) + " lost its icon");
        continue;
      }
      // Ornaments, such as the dot of the hour, may stand on an edge.
      if (box.width < 2 || box.height < 2 || !(element.textContent?.trim() || element.matches("svg, img, button, input, select, textarea"))) continue;
      // The boxes that hold it: the panel or page, and every surface with a border, a background or a scroll of its own.
      for (let holder = element.parentElement; holder && root.contains(holder); holder = holder.parentElement) {
        const style = getComputedStyle(holder);
        const edge = holder.getBoundingClientRect();
        if (style.overflowX !== "visible" && holder !== root) {
          // It clips: words may end in an ellipsis, not be cut.
          if (style.overflowX === "hidden" && style.textOverflow !== "ellipsis" && box.right > edge.right + 1.5) found.push(words(element, box.right - edge.right));
          break;
        }
        const surface = holder === root || style.backgroundColor !== "rgba(0, 0, 0, 0)" || style.borderRightWidth !== "0px" || style.boxShadow !== "none";
        if (surface && (box.right > edge.right + 1.5 || box.left < edge.left - 1.5)) {
          found.push(words(element, Math.max(box.right - edge.right, edge.left - box.left)));
          break;
        }
      }
    }
    if (root.scrollWidth > Math.ceil(outer.width)) found.push(`it scrolls sideways: ${root.scrollWidth} in ${Math.round(outer.width)}`);
    return [...new Set(found)].slice(0, 8);
  });
}

for (const zoom of [1, 1.25]) {
  for (const width of [1200, 1000, 900]) {
    test.describe(`${width} px, text at ${zoom * 100}%`, () => {
      test.use({ viewport: { width: Math.floor(width / zoom), height: Math.floor(800 / zoom) }, deviceScaleFactor: zoom });
      for (const [hash, scenario] of PAGES) {
        test(`${hash} (${scenario}) fits beside the assistant`, async ({ page }) => {
          await page.emulateMedia({ reducedMotion: "reduce" });
          await page.clock.setFixedTime(TIME);
          await page.goto(`/?lang=it&scenario=${scenario}&simulate=0${hash}`);
          const main = page.locator("main");
          await expect(main.locator("h1").first()).toBeVisible();
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          expect(await sticksOut(page, "page"), "without the assistant").toEqual([]);
          expect(await idleBars(page), "scroll bars").toEqual([]);

          await page.keyboard.press("ControlOrMeta+j");
          const dock = page.getByRole("complementary", { name: "Assistente AI" });
          await expect(dock.getByRole("textbox", { name: "Messaggio" })).toBeFocused();
          expect(await sticksOut(page, "dock"), "in the panel").toEqual([]);
          const panel = await dock.boundingBox();
          const under = await main.boundingBox();
          if (!panel || !under) throw new Error("no layout");
          expect(panel.x + panel.width, "the panel is all in the window").toBeLessThanOrEqual(Math.floor(width / zoom) + 1);
          if (width / zoom >= 824) {
            expect(under.x + under.width, "the page ends where the panel starts").toBeLessThanOrEqual(panel.x + 1);
            expect(await sticksOut(page, "page"), "beside the assistant").toEqual([]);
          } else {
            // In the place of the page: nothing is half covered, and closing it gives the page back.
            await expect(main).toBeHidden();
            await page.keyboard.press("ControlOrMeta+j");
            await expect(main).toBeVisible();
          }
        });
      }
    });
  }
}

test("a long step of the first launch scrolls inside its window, not the window with it", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 640 });
  await page.goto("/?lang=en&scenario=first-run#/today");
  await page.getByRole("button", { name: "Get started" }).click();
  await page.getByRole("radio", { name: /Claude Code/ }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Go on" }).click();
  await page.getByRole("button", { name: "I understand" }).click();
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Add your first course" })).toBeVisible();
  expect(await idleBars(page)).toEqual([]);
});

test("another page is shown even when the assistant had taken its place", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 640 });
  await page.goto("/?lang=it&scenario=default&simulate=0#/today");
  await expect(page.locator("h1").first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(page.locator("main")).toBeHidden();
  await page.getByRole("link", { name: "Calendario" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Calendario" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Assistente AI" })).toHaveCount(0);
});

test("a notice takes its own room under the page, and goes away by itself", async ({ page }) => {
  await page.clock.install({ time: TIME });
  await page.goto("/?lang=it&scenario=assistant-codex-it&simulate=0#/settings/assistant");
  await expect(page.locator("h1").first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+j");
  await page.getByRole("button", { name: "Slide L11 Campionamento" }).click();
  const notice = page.getByText("Apertura di L11 Campionamento_Online.pptx…");
  await expect(notice).toBeVisible();
  const [box, main] = [await notice.boundingBox(), await page.locator("main").boundingBox()];
  expect(box && main && box.y >= main.y + main.height).toBe(true);
  await page.clock.runFor(7000);
  await expect(notice).toHaveCount(0);
});

test("a narrow week keeps the name of a course on one line, and says it whole elsewhere", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.clock.setFixedTime(TIME);
  await page.goto("/?lang=it&scenario=workspace&simulate=0#/calendar");
  const lessons = page.locator("main [data-event]");
  await expect(lessons.first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // One line of a name is 16 px high, whatever its length; two lines, or a word broken in two, are 32.
  const heights = await lessons.evaluateAll((blocks) => blocks.map((block) => Math.max(...[...block.querySelectorAll("[lang]")].map((name) => name.getBoundingClientRect().height))));
  expect(heights.length).toBeGreaterThan(3);
  expect(Math.max(...heights)).toBeLessThan(20);
  const lesson = page.getByRole("button", { name: /^Microeconomics, Lezione 5, / });
  await expect(lesson).toHaveAttribute("title", /^Microeconomics, Lezione 5, /);
  await lesson.click();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Microeconomics" })).toBeVisible();
});
