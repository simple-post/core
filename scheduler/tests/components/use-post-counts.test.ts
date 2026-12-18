import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { usePostCounts } from "@/hooks/use-posts";

jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQuery: jest.fn(),
}));
jest.mock("@/lib/i18n/use-ui-copy", () => ({ useUiCopy: () => ({ copy: (value: string) => value }) }));

function options() {
  return jest.mocked(useQuery).mock.calls.at(-1)![0] as { placeholderData?: unknown };
}

describe("usePostCounts", () => {
  it("shows no placeholder counts without a category filter", () => {
    usePostCounts();
    expect(options().placeholderData).toBeUndefined();
    usePostCounts(null);
    expect(options().placeholderData).toBeUndefined();
  });

  it("keeps the previous counts while switching between categories", () => {
    usePostCounts("cat-1");
    expect(options().placeholderData).toBe(keepPreviousData);
  });
});
