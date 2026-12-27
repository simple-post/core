import { bottomInset } from "@/mcp-ui/use-host-insets";

describe("bottomInset", () => {
  it("clears ChatGPT's message box in fullscreen, where the host reports no inset", () => {
    expect(bottomInset({ displayMode: "fullscreen" }, true)).toBe(320);
  });

  it("adds nothing inline or in other hosts", () => {
    expect(bottomInset({ displayMode: "inline" }, true)).toBe(0);
    expect(bottomInset({ displayMode: "fullscreen" }, false)).toBe(0);
    expect(bottomInset(undefined, true)).toBe(0);
  });

  it("uses the inset a host reports", () => {
    expect(
      bottomInset({ displayMode: "fullscreen", safeAreaInsets: { top: 0, right: 0, bottom: 34, left: 0 } }, false),
    ).toBe(34);
  });
});
