/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { useRepeatSchedule } from "@/components/repeat-picker";

let mockEnabled = false;
jest.mock("@/hooks/use-features", () => ({
  useFeatures: () => ({ hasFeature: (feature: string) => feature === "BIGBANG" && mockEnabled }),
}));

function Picker() {
  const repeat = useRepeatSchedule();
  return createElement(
    "div",
    null,
    repeat.picker("2030-01-31", "10:30"),
    createElement("button", { disabled: repeat.invalid("2030-01-31", "10:30") }, "Schedule"),
  );
}
afterEach(cleanup);
it("leaves scheduling unchanged outside the pilot", () => {
  mockEnabled = false;
  render(createElement(Picker));
  expect(screen.queryByRole("combobox")).toBeNull();
});
it("customizes the end date or repeats indefinitely without listing dates", () => {
  mockEnabled = true;
  render(createElement(Picker));
  const preset = screen.getByRole("combobox", { name: "Repeat" });
  fireEvent.change(preset, { target: { value: "quarterly" } });
  expect(screen.queryByText(/posts including the first/)).toBeNull();
  expect(screen.queryByText(/Apr 30, 2030/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Ends"), { target: { value: "date" } });
  fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2030-01-30" } });
  expect(screen.getByRole("alert").textContent).toBe("Invalid dates.");
  fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2030-07-31" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(screen.getByLabelText("Ends"), { target: { value: "never" } });
  expect(screen.queryByLabelText("End date")).toBeNull();
  expect(screen.queryByLabelText("Posts")).toBeNull();
  fireEvent.change(preset, { target: { value: "none" } });
  expect(screen.queryByLabelText("End date")).toBeNull();
});

it("blocks an invalid interval and re-enables scheduling after correction", () => {
  mockEnabled = true;
  render(createElement(Picker));
  fireEvent.change(screen.getByLabelText("Repeat"), { target: { value: "custom" } });
  const submit = screen.getByRole("button") as HTMLButtonElement;
  fireEvent.change(screen.getByLabelText("Every"), { target: { value: "0" } });
  expect(submit.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Every"), { target: { value: "3" } });
  expect(submit.disabled).toBe(false);
});
