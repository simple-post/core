import { test, expect, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { configuredAppRoot } from "../src/app-root.js";

const schedulerRoot = path.join(configuredAppRoot(), "scheduler");
const schedulerRequire = createRequire(path.join(schedulerRoot, "package.json"));
const { build } = schedulerRequire("esbuild") as typeof import("esbuild");

test.use({ locale: "en-GB", timezoneId: "UTC", viewport: { width: 1200, height: 900 } });

async function appStyles(page: Page) {
  const cssPath = path.join(schedulerRoot, "app/globals.css");
  const css = await schedulerRequire("postcss")([
    schedulerRequire("@tailwindcss/postcss")({ base: schedulerRoot }),
  ]).process(await readFile(cssPath, "utf8"), { from: cssPath });
  await page.addStyleTag({ content: css.css });
}

async function openPicker(page: Page, initial = "2026-12-09", mode = "schedule") {
  const bundle = await build({
    absWorkingDir: schedulerRoot,
    stdin: {
      resolveDir: schedulerRoot,
      loader: "tsx",
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ScheduleDateTimePicker, DateTimeField } from './components/schedule-date-time-picker';


        import { SchedulePostDialogView } from './components/schedule-post-dialog-view';
        function Composer() {
          const [due,setDue]=useState("");
          const [open,setOpen]=useState(true);
          if('${mode}'==='deadline')return <><DateTimeField value={due} onChange={setDue} label="Internal deadline" clearable allowPast/><output aria-label="Deadline">{due}</output></>;
          if('${mode}'==='approved')return <><SchedulePostDialogView open={open} onOpenChange={setOpen} busy={false} onSchedule={async value=>{setDue(value.toISOString());return true;}}/><output aria-label="Release">{due}</output></>;

          const [date, setDate] = useState('${initial}');
          const [time, setTime] = useState('18:45');
          return <>
            <ScheduleDateTimePicker
              scheduledDate={date}
              scheduledTime={time}
              onScheduledDateChange={setDate}
              onScheduledTimeChange={setTime}
            />
            <output aria-label="Accepted date">{date}</output><output aria-label="Accepted time">{time}</output>
          </>;
        }

        createRoot(document.getElementById('root')).render(<Composer />);
      `,
    },
    bundle: true,
    format: "iife",
    write: false,
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });

  await page.clock.setFixedTime(new Date("2026-12-09T14:00:00Z"));
  await page.setContent('<html lang="en-GB"><body><div id="root"></div></body></html>');
  if (mode !== "schedule") await appStyles(page);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  if (mode === "approved") await page.locator("button[data-schedule-picker]").click();
  else await page.locator("#root button").first().click();
}

test("opens on the saved month and accepts a manually entered date", async ({ page }) => {
  await openPicker(page, "2027-02-20");
  await expect(page.getByRole("grid")).toHaveAccessibleName(/February 2027/);
  const date = page.getByPlaceholder("YYYY-MM-DD");
  await date.fill("2027-02-31");
  await date.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("Accepted date")).toHaveText("2027-02-20");
  await date.fill("2028-02-29");
  await date.press("Enter");
  await expect(page.getByLabel("Accepted date")).toHaveText("2028-02-29");
  await expect(page.getByRole("grid")).toHaveAccessibleName(/February 2028/);
});
test("types a same-day time even when its first hour digit would be in the past", async ({ page }) => {
  await openPicker(page);
  const field = page.getByLabel("Time", { exact: true });
  const acceptedTime = page.getByLabel("Accepted time");
  await expect(field).toHaveValue("6:45 PM");

  await field.click({ position: { x: 8, y: 7 } });
  await page.keyboard.press("1");
  await expect(acceptedTime).toHaveText("18:45");
  await page.keyboard.type("753");
  await expect(field).toHaveValue("5:53 PM");
  await expect(acceptedTime).toHaveText("17:53");

  await field.click({ position: { x: 8, y: 7 } });
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowUp");
  await expect(acceptedTime).toHaveText("17:54");

  await field.click({ position: { x: 8, y: 7 } });
  await page.keyboard.press("1");
  await page.getByText("Time", { exact: true }).click();
  await expect(field).toHaveValue("5:54 PM");
  await expect(acceptedTime).toHaveText("17:54");
});

test("keeps a deadline optional and clears it after a preset", async ({ page }) => {
  await openPicker(page, "", "deadline");
  await expect(page.getByLabel("Deadline", { exact: true })).toBeEmpty();
  await page.getByText("Tomorrow morning").click();
  await expect(page.getByLabel("Deadline", { exact: true })).toHaveText("2026-12-10T09:00");
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByLabel("Deadline", { exact: true })).toBeEmpty();
});
test("approved drafts submit the typed date and clock selection through the schedule dialog", async ({ page }) => {
  await openPicker(page, "", "approved");
  const day = page.getByPlaceholder("YYYY-MM-DD");
  await day.click();
  await expect(day).toBeFocused();
  await day.fill("2027-01-03");
  await expect(day).toHaveValue("2027-01-03");
  await day.press("Tab");
  await expect(page.getByRole("grid")).toHaveAccessibleName(/January 2027/);
  await page.getByRole("button", { name: "Choose a time" }).click();
  await page
    .getByRole("button", { name: /8:30 AM/i, exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(page.getByLabel("Release")).toHaveText("2027-01-03T08:30:00.000Z");
});
test("applies a quick pick inside the mobile drawer", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openPicker(page, "", "deadline");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByText("In 1 hour").click();
  await expect(page.getByLabel("Deadline", { exact: true })).toHaveText("2026-12-09T15:00");
});

test("fits distinct destination badges in a narrow week and mobile agenda", async ({ page }) => {
  const bundle = await build({
    absWorkingDir: schedulerRoot,
    stdin: {
      resolveDir: schedulerRoot,
      loader: "tsx",
      contents: `
 import React from "react";
 import {createRoot} from "react-dom/client";
 import {ScheduleCalendarView} from "./components/visual/schedule-calendar";
 import {getCalendarRange,dayKey} from "./lib/calendar-range";
 const now=new Date("2027-01-13T10:00:00Z");
 const entry={key:"entry",time:now,isSlot:false,posts:[{id:"one",status:"published",message:"Weekly updates",platforms:["linkedin","linkedin","instagram","twitter","x","youtube","facebook"]}]};
 const noop=()=>{};
 createRoot(document.getElementById("root")).render(<ScheduleCalendarView view="week" periodLabel="January" range={getCalendarRange("week",now)} anchorDate={now} now={now} entriesByDay={new Map([[dayKey(now),[entry]]])} setAnchorDate={noop} setView={noop} move={noop} onToday={noop} renderAction={({children,className,target})=><a data-action={target.kind} className={className}>{children}</a>}/>);
 `,
    },
    bundle: true,
    format: "iife",
    write: false,
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  });
  await page.setContent('<div id="root"></div>');
  await appStyles(page);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  for (const width of [800, 375]) {
    await page.setViewportSize({ width, height: 820 });
    const card = page.locator('[data-action="post"]:visible');
    await expect(card).toHaveCount(1);
    await expect(card.locator('[title="LinkedIn"]')).toHaveCount(1);
    await expect(card.locator("span[title][aria-label]")).toHaveCount(width === 800 ? 3 : 5);
    if (width === 800) await expect(card).toContainText("+2");
    expect(
      await card.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return [...node.querySelectorAll("span[title]")].every((icon) => {
          const rect = icon.getBoundingClientRect();
          return rect.left >= box.left && rect.right <= box.right && rect.width <= 16;
        });
      }),
    ).toBe(true);
  }
});

test("enters an exact time in the approved post dialog with the keyboard", async ({ page }) => {
  await openPicker(page, "", "approved");
  const day = page.getByPlaceholder("YYYY-MM-DD");
  await day.selectText();
  await day.pressSequentially("2027-07-14");
  await day.press("Enter");
  const clock = page.getByLabel("Time", { exact: true });
  await clock.click({ position: { x: 16, y: 17 } });
  await page.keyboard.type("1743");
  await expect(clock).toHaveValue("5:43 PM");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(page.getByLabel("Release")).toHaveText("2027-07-14T17:43:00.000Z");
});

test("rejects past and invalid times without replacing a valid selection", async ({ page }) => {
  await openPicker(page);
  const clock = page.getByLabel("Time", { exact: true });
  for (const value of ["12:05", "25:82"]) {
    await clock.fill(value);
    await clock.press("Enter");
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByLabel("Accepted time")).toHaveText("18:45");
  }
  await clock.fill("21:07");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByLabel("Accepted time")).toHaveText("21:07");
  await clock.click({ position: { x: 16, y: 17 } });
  await page.keyboard.type("5:30 pm");
  await expect(clock).toHaveValue("5:30 PM");
  await expect(page.getByLabel("Accepted time")).toHaveText("17:30");
});
