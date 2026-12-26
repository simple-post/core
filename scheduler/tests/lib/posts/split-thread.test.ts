import { splitThread, threadBudget } from "@/lib/posts/split-thread";

test("uses X weighted limits, keeps links intact and preserves all words", () => {
  const fits = threadBudget(["twitter", "threads"], false)!;
  const link = "https://example.com/" + "a".repeat(312);
  const text = "猫".repeat(120) + " " + link + " " + "word ".repeat(110);
  const { parts } = splitThread(text, fits);
  expect(parts?.[0]).toContain(link);
  expect(parts?.join(" ")).toEqual(text.trim());
  expect(parts?.every((part, i) => fits(part, i === 0))).toBe(true);
});
test("handles joined emoji and respects Bluesky graphemes", () => {
  const emoji = "👩‍💻";
  const { parts } = splitThread(emoji.repeat(301), threadBudget(["bluesky"], false)!);
  expect(parts).toEqual([emoji.repeat(300), emoji]);
});
test("splits Telegram media captions and gives replies the full budget", () => {
  const text = "a".repeat(3000);
  expect(splitThread(text, threadBudget(["telegram"], true)!).parts?.map((p) => p.length)).toEqual([1024, 1976]);
});
test("prefers paragraphs, refuses oversized links and never truncates at plan limits", () => {
  const fits = threadBudget(["threads"], false)!;
  const paragraph = "b".repeat(310);
  expect(splitThread(paragraph + "\n\n" + paragraph, fits).parts).toEqual([paragraph, paragraph]);
  expect(splitThread("https://example.com/" + "x".repeat(600), fits).error).toBe("oversize");
  expect(splitThread("x".repeat(1010), fits, 2).error).toBe("limit");
  expect(threadBudget(["linkedin", "x"], false)).toBeUndefined();
  expect(threadBudget([], false)).toBeUndefined();
});
