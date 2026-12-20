import { createHmac } from "node:crypto";

import { parseStoryEvent, validSignature } from "@/lib/social/story-replies";
const event = {
  sender: { id: "11" },
  recipient: { id: "22" },
  timestamp: Date.now(),
  message: { mid: "m", text: "hello", reply_to: { story: { id: "33" } } },
};
it("ignores ordinary DMs, echoes, and stale events", () => {
  expect(parseStoryEvent(event)).toMatchObject({ story: "33", sender: "11", body: "hello" });
  for (const message of [
    { ...event.message, reply_to: undefined },
    { ...event.message, is_echo: true },
  ])
    expect(parseStoryEvent({ ...event, message })).toBeUndefined();
  expect(parseStoryEvent(event, event.timestamp + 86_400_000)).toBeUndefined();
});
it("authenticates exact bytes", () => {
  const raw = Buffer.from("data");
  const mac = "sha256=" + createHmac("sha256", "test").update(raw).digest("hex");
  expect(validSignature(raw, mac, "test")).toBe(true);
  expect(validSignature(Buffer.from("other"), mac, "test")).toBe(false);
});
