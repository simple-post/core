import { NextRequest } from "next/server";

import { POST as like } from "@/app/api/feed/items/[id]/like/route";
import { POST as reply } from "@/app/api/feed/items/[id]/reply/route";
import { likeFeedItem, replyToFeedItem } from "@/lib/feed/store";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { UnauthorizedError } from "@/lib/utils/errors";

jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: jest.fn() }));
jest.mock("@/lib/feed/store", () => ({ likeFeedItem: jest.fn(), replyToFeedItem: jest.fn() }));

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireBrowserSession).mockResolvedValue({ user: { id: "reader" } } as never);
});

it.each([like, reply])("requires a browser session and an explicit account before a social write", async (post) => {
  const send = (body: string) =>
    post(new NextRequest("https://example.invalid/api/feed/items/1/action", { method: "POST", body }), {
      params: Promise.resolve({ id: "1" }),
    });
  jest.mocked(requireBrowserSession).mockRejectedValueOnce(new UnauthorizedError());
  await expect(send('{"accountId":"a","body":"Hi"}')).resolves.toMatchObject({ status: 401 });
  for (const body of ["{", '{"body":"Hi"}', '{"accountId":" ","body":"Hi"}'])
    await expect(send(body)).resolves.toMatchObject({ status: 400 });
  expect(likeFeedItem).not.toHaveBeenCalled();
  expect(replyToFeedItem).not.toHaveBeenCalled();
});
