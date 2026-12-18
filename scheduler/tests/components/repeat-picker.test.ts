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
  return useRepeatSchedule().picker("2030-01-31", "10:30");
}
afterEach(cleanup);
it("leaves scheduling unchanged outside the pilot", () => {
  mockEnabled = false;
  render(createElement(Picker));
  expect(screen.queryByRole("combobox")).toBeNull();
});
it("previews quarterly dates, customizes the end date and switches repeats off", () => {
  mockEnabled = true;
  render(createElement(Picker));
  const preset = screen.getByRole("combobox", { name: "Repeat" });
  fireEvent.change(preset, { target: { value: "quarterly" } });
  expect(screen.getByText(/4 posts including the first/)).toBeTruthy();
  expect(screen.getByText(/Apr 30, 2030/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Ends"), { target: { value: "date" } });
  fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2030-07-31" } });
  expect(screen.getByText(/3 posts including the first/)).toBeTruthy();
  fireEvent.change(preset, { target: { value: "none" } });
  expect(screen.queryByLabelText("End date")).toBeNull();
});
