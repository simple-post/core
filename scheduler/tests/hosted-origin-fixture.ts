import type * as Profile from "../hosted-config/public";

// Origin and handoff tests vary these two settings per case. The deployed
// profile is static, so changing process.env alone cannot exercise those cases.
jest.mock("../hosted-config/public", () => {
  const { hostedPublic } = jest.requireActual<typeof Profile>("../hosted-config/public");
  return {
    hostedPublic: {
      ...hostedPublic,
      get NEXT_PUBLIC_APP_URL() {
        return process.env.NEXT_PUBLIC_APP_URL;
      },
      get NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS() {
        return process.env.NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS;
      },
    },
  };
});
