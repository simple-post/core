import { createElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";

import { DestinationSummary } from "@/components/destination-summary";
import { accountTitle, getAccountDisplayName } from "@/components/visual/platforms";
import type { ConnectedAccount } from "@/types";

describe("account titles", () => {
  it.each([
    ["x", "Edmund", "edmund", "@edmund"],
    ["threads", "Edmund", "@edmund", "@edmund"],
    ["facebook", "Edmund Clompton", "@edmund", "Edmund Clompton · @edmund"],
    ["youtube", "edmund", "@Edmund", "edmund"],
  ])("does not repeat the %s handle", (platform, displayName, username, title) => {
    expect(accountTitle({ platform, displayName, username } as Parameters<typeof accountTitle>[0])).toBe(title);
  });

  it("shows a stored @ only once", () => {
    expect(getAccountDisplayName({ platform: "threads", username: "@edmund" } as ConnectedAccount)).toBe("@edmund");
  });
});

describe("destination status", () => {
  const account = { id: "a", platform: "pinterest", username: "edmund" } as ConnectedAccount;
  const render = (code: string) =>
    renderToStaticMarkup(
      createElement(DestinationSummary, {
        accounts: [account],
        validation: {
          results: [{ accountId: "a", isValid: false, errors: [{ code, message: code }], warnings: [] }],
          summary: {},
        } as unknown as Parameters<typeof DestinationSummary>[0]["validation"],
      }),
    );

  it("asks for setup only when a choice is missing", () => {
    expect(render("pinterest_board_required")).toContain("Needs setup");
    expect(render("text_too_long")).toContain("Needs attention");
    expect(render("text_too_long")).not.toContain("Needs setup");
  });
});
