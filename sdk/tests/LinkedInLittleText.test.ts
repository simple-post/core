import { linkedInLittleText } from "../src/publishers/linkedin/little-text";

/** What LinkedIn shows once it has read the escapes. */
const shown = (text: string) => text.replaceAll(/\\([\\|{}@[\]()<>#*_~])/g, "$1");

describe("linkedInLittleText", () => {
  it("escapes every character LinkedIn reserves", () => {
    expect(linkedInLittleText(String.raw`\ | { } @ [ ] ( ) < > # * _ ~`)).toBe(
      String.raw`\\ \| \{ \} \@ \[ \] \( \) \< \> \# \* \_ \~`,
    );
  });

  it.each(["#SaaS", "New: #launch.", "(#launch", "#über #日本 #2026goals", "line\n#next"])(
    "keeps the hashtags in %j",
    (text) => {
      expect(linkedInLittleText(text)).not.toContain(String.raw`\#`);
    },
  );

  it.each([
    ["C# and F#", String.raw`C\# and F\#`],
    ["We are #1", String.raw`We are \#1`],
    ["## Heading", String.raw`\#\# Heading`],
    ["https://example.com/a_b#part", String.raw`https://example.com/a\_b\#part`],
    ["@[Eddy](urn:li:person:1)", String.raw`\@\[Eddy\]\(urn:li:person:1\)`],
  ])("shows %j as typed", (text, expected) => {
    expect(linkedInLittleText(text)).toBe(expected);
    expect(shown(expected)).toBe(text);
  });

  it("leaves ordinary text, emoji and line breaks alone", () => {
    const text = "Prices: $9.99 & up, 50% off! 🚀\n\n• Café – it’s open";
    expect(linkedInLittleText(text)).toBe(text);
  });
});
