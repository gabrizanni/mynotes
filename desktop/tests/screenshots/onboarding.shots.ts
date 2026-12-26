import { expect, test } from "@playwright/test";

import { NEW_COURSE_KEY, STORAGE_KEY } from "../../src/features/onboarding/storage";
import { LANGS, ONBOARDING_SCENES, onSystem, THEMES } from "./scenes";

for (const { lang, locale } of LANGS) {
  test.describe(`onboarding ${lang}`, () => {
    test.use({ locale });
    for (const theme of THEMES) {
      for (const scene of ONBOARDING_SCENES) {
        const name = `onboarding-${scene.name}-${lang}-${theme}`;
        test(name, async ({ page }) => {
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          page.on("console", (message) => {
            if (message.type() === "error") errors.push(message.text());
          });
          await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
          await page.clock.setFixedTime(new Date(scene.time));
          await onSystem(page, scene.os);
          const seed = scene.seed?.(lang) ?? null;
          await page.addInitScript(
            ([key, value]) => {
              if (value) window.localStorage.setItem(key, value);
              else window.localStorage.removeItem(key);
            },
            [scene.later ? NEW_COURSE_KEY : STORAGE_KEY, seed ? JSON.stringify(seed) : ""] as const,
          );
          const hash = `#/${scene.later ? "courses/new" : "welcome"}/${scene.step}`;
          await page.goto(`/?lang=${lang}&scenario=${scene.scenario}&simulate=0${hash}`);
          await expect(page.locator("h1").first()).toBeVisible();
          await expect(page).toHaveURL(new RegExp(`${hash}$`));
          if (scene.act) await scene.act(page, lang);
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          await page.waitForTimeout(400);
          await page.screenshot({ path: `tests/shots/${name}.png` });
          expect(errors, "console and page errors").toEqual([]);
        });
      }
    }
  });
}
