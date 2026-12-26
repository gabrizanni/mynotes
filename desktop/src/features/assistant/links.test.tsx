import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { catalogs, I18nProvider, LANGS } from "../../i18n";
import { createRpcClient } from "../../rpc/client";
import { createMockTransport } from "../../rpc/transports/mock";
import { createAppStore, initialAppState, routeToHash, StoreProvider } from "../../state";
import { Conversation } from "./Conversation";
import { DESTINATIONS, linkOf } from "./links";
import { providerInfo, splitInline, type Turn } from "./model";

afterEach(cleanup);

const address = (path: string) => `mynotes:/${path.replace("{course}", "STAT")}`;

describe("the screens a reply can offer", () => {
  it.each(DESTINATIONS)("$path is a route of the app, called there as in the table", (destination) => {
    const link = linkOf(address(destination.path));
    if (link?.kind !== "screen") throw new Error(`not recognised: ${destination.path}`);
    // A path that no route has would lead somewhere else, and read back as that.
    expect(routeToHash(link.route)).toBe(`#/${destination.path.replace("{course}", "STAT")}`);
    for (const lang of LANGS) {
      const said = destination.label.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], catalogs[lang]);
      expect(link.name[lang]).toBe(said);
    }
  });

  it("is found in a named link, a bare address and code", () => {
    for (const reply of ["[qui](mynotes:/settings/calendars)", "mynotes:/settings/calendars", "`mynotes:/settings/calendars`", "[x](mynotes://settings/calendars)"]) {
      expect(splitInline(reply)).toMatchObject([{ kind: "link", link: { kind: "screen", route: { name: "settings", section: "calendars" }, course: null } }]);
    }
    expect(linkOf("mynotes:/courses/STAT/profile")).toMatchObject({ course: "STAT", route: { name: "course", code: "STAT", tab: "profile" } });
  });

  it.each([
    "mynotes:/chat",
    "mynotes:/settings",
    "mynotes:/settings/nothing",
    "mynotes:/settings/calendars?x=1",
    "mynotes:/settings/calendars/../../today",
    "mynotes:/courses/STAT",
    "mynotes:/courses/ST%2FAT/notes",
    "mynotes:/welcome/privacy",
  ])("leaves %s as text", (target) => {
    expect(linkOf(target)).toBeNull();
    expect(splitInline(`[Apri](${target})`)).toEqual([{ kind: "link", text: "Apri", raw: target, link: null }]);
  });

  it("is a button with the app's own words, that goes there", async () => {
    const app = createAppStore(createRpcClient(createMockTransport()), initialAppState({ assistantOpen: true }));
    const turn: Turn = {
      id: "turn-1",
      message: "?",
      text: "Si fa nei calendari.\n\n[Premi qui per tutto](mynotes:/settings/calendars)\n\n[Chat principale](mynotes:/chat)",
      tools: [],
      state: "completed",
      error: null,
    };
    render(
      <StoreProvider value={app}>
        <I18nProvider lang="it">
          <Conversation turns={[turn]} provider={providerInfo("agy")} onFix={() => undefined} />
        </I18nProvider>
      </StoreProvider>,
    );
    expect(screen.queryByRole("button", { name: /Chat principale|Premi qui/ })).toBeNull();
    expect(screen.getByText("Chat principale")).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Apri Calendari" }));
    expect(app.store.getState().ui.route).toEqual({ name: "settings", section: "calendars" });
  });
});
