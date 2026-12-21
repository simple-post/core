/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { NumberInput } from "@/components/ui/number-input";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ComposerFirstComment } from "@/components/visual/composer-first-comment";
import { postCardDateLabel } from "@/components/visual/post-card-summary";
import { sourceCopy } from "@/lib/i18n/source-copy";

afterEach(cleanup);

it("uses the last save for a draft card even when originally created long ago", () => {
  expect(postCardDateLabel({ status: "draft", createdAt: new Date(0), updatedAt: new Date() }, "en", sourceCopy)).toBe(
    "Saved just now",
  );
});

it("keeps an invalid delay visible and blocks submission until corrected", () => {
  const onChange = jest.fn();
  const { container } = render(
    createElement("form", null, createElement(NumberInput, { value: 18, min: 1, max: 720, onChange })),
  );
  const input = screen.getByRole("textbox") as HTMLInputElement;
  for (const value of ["-3", "99999", "0", "2.5", ""]) {
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    expect(input.value).toBe(value);
    expect(container.querySelector("form")!.checkValidity()).toBe(false);
  }
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "22" } });
  expect(onChange).toHaveBeenCalledWith(22);
  expect(input.checkValidity()).toBe(true);
});

it("preserves 25 minutes when showing the delay in hours", () => {
  const onChange = jest.fn();
  render(
    createElement(TooltipProvider, {
      children: createElement(ComposerFirstComment, {
        settings: { enabled: true, text: "test", delayMinutes: 25 },
        accounts: [{ id: "x", platform: "x", scope: null }],
        onChange,
      }),
    }),
  );
  fireEvent.change(screen.getByLabelText("Delay unit"), { target: { value: "hours" } });
  expect(onChange).not.toHaveBeenCalled();
  expect((screen.getByLabelText("First comment delay") as HTMLInputElement).value).toBe("0");
  expect((screen.getByLabelText("Minutes") as HTMLInputElement).value).toBe("25");
  fireEvent.change(screen.getByLabelText("First comment delay"), { target: { value: "1" } });
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ delayMinutes: 85 }));
});
