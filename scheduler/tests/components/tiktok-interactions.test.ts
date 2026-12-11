/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, render } from "@testing-library/react";

import { TikTokPrivacyRow, TikTokSettingsView } from "@/components/visual/tiktok-settings";

afterEach(cleanup);

it("does not opt into interactions when the creator allows them", () => {
  const change = jest.fn();
  render(
    createElement(TikTokSettingsView, {
      accounts: [
        {
          id: "tik",
          platform: "tiktok",
          username: "creator",
          displayName: "Creator",
          email: null,
          platformAccountId: "creator",
        },
      ],
      accountOptions: {},
      onAccountOptionsChange: change,
      renderCreatorRow: (props) =>
        createElement(TikTokPrivacyRow, {
          ...props,
          unavailable: false,
          query: {
            isLoading: false,
            data: {
              commentDisabled: false,
              duetDisabled: false,
              stitchDisabled: false,
              canPost: true,
              blockReason: null,
              errorCode: null,
              fetchedAt: "2026-12-10T12:00:00Z",
              creatorAvatarUrl: null,
              creatorNickname: "Creator",
              creatorUsername: "creator",
              privacyLevelOptions: ["PUBLIC_TO_EVERYONE"],
              maxVideoPostDurationSec: 60,
            },
          },
        }),
    }),
  );
  expect(change).not.toHaveBeenCalled();
});
