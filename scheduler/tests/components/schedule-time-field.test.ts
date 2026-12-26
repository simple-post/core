/** @jest-environment jsdom */
Object.defineProperty(process.env, "NODE_ENV", { value: "test", writable: true });
import { createElement, useState } from "react";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { DateTimeField } from "@/components/schedule-date-time-picker";

jest.mock("@/components/ui/use-mobile", () => ({ useIsMobile: () => false }));

const saved = jest.fn();
function Field() {
  const [value, setValue] = useState("2030-01-01T09:00");
  return createElement(DateTimeField, {
    value,
    onChange: (next: string) => {
      saved(next);
      setValue(next);
    },
  });
}
const time = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Time" });
const type = (value: string) => fireEvent.change(time(), { target: { value } });

beforeEach(() => {
  saved.mockClear();
  jest.useFakeTimers({ now: new Date(2029, 11, 31, 10, 2, 30), doNotFake: ["requestAnimationFrame"] });
  render(createElement(Field));
  fireEvent.click(screen.getByRole("button"));
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

it("shows and accepts AM/PM where the rest of the app does", () => {
  expect(time().value).toBe("9:00 AM");
  // The time stays as typed until its half of the day is known.
  type("5:30");
  expect(time().value).toBe("5:30");
  expect(saved).not.toHaveBeenCalled();
  type("5:30 pm");
  expect(saved).toHaveBeenLastCalledWith("2030-01-01T17:30");
  expect(time().value).toBe("5:30 PM");
});

it("still accepts 24-hour times", () => {
  type("17:45");
  expect(saved).toHaveBeenLastCalledWith("2030-01-01T17:45");
  type("8:15");
  fireEvent.blur(time());
  expect(saved).toHaveBeenLastCalledWith("2030-01-01T08:15");
});

it("offers a round time in an hour", () => {
  fireEvent.click(screen.getByRole("button", { name: /In 1 hour/ }));
  expect(saved).toHaveBeenLastCalledWith("2029-12-31T11:05");
});
