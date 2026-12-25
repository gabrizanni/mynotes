/** The corners of the rows in a card, with the real stylesheets: a row under the pointer has a background of its own. */
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Button, Card, List, ListRow } from "..";
import cardCss from "../Card/Card.module.css?raw";
import rowCss from "./ListRow.module.css?raw";

let sheet: HTMLStyleElement;
beforeEach(() => {
  sheet = document.createElement("style");
  sheet.textContent = `${cardCss.replace("var(--radius-card)", "16px")}\n${rowCss}`;
  document.head.append(sheet);
});
afterEach(() => sheet.remove());

const corners = (element: Element) => {
  const { borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius } = getComputedStyle(element);
  return [borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius].map((radius) => radius || "0px").join(" ");
};

describe("rows in a card", () => {
  it("follow the corners of the card, not those of a button beside them", () => {
    const { container } = render(
      <Card padding="none">
        <List>
          <li>
            <ListRow title="First" href="#1" />
          </li>
          <li>
            <ListRow title="Middle" href="#2" />
          </li>
          <li>
            <ListRow title="Last" href="#3" />
            <Button>Open</Button>
          </li>
        </List>
      </Card>,
    );
    expect([...container.querySelectorAll("a")].map(corners)).toEqual(["16px 16px 0px 0px", "0px 0px 0px 0px", "0px 0px 0px 16px"]);
  });
});
