import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import path from "node:path";
import { configuredAppRoot } from "../src/app-root.js";

const schedulerRoot = path.join(configuredAppRoot(), "scheduler");
const schedulerRequire = createRequire(path.join(schedulerRoot, "package.json"));
const { build } = schedulerRequire("esbuild") as typeof import("esbuild");

test.use({ locale: "en-GB", timezoneId: "UTC", viewport: { width: 1200, height: 900 } });

test("types a same-day time even when its first hour digit would be in the past", async ({ page }) => {
  const bundle = await build({
    absWorkingDir: schedulerRoot,
    stdin: {
      resolveDir: schedulerRoot,
      loader: "tsx",
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ScheduleDateTimePicker } from './components/schedule-date-time-picker';

        function Composer() {
          const [date, setDate] = useState('2026-12-09');
          const [time, setTime] = useState('18:45');
          return <>
            <ScheduleDateTimePicker
              scheduledDate={date}
              scheduledTime={time}
              onScheduledDateChange={setDate}
              onScheduledTimeChange={setTime}
            />
            <output aria-label="Accepted time">{time}</output>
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
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.getByRole("button", { name: /Wed,? Dec 9/ }).click();
  const field = page.getByLabel("Time", { exact: true });
  const acceptedTime = page.getByLabel("Accepted time");
  await expect(field).toHaveValue("18:45");

  await field.click({ position: { x: 8, y: 7 } });
  await page.keyboard.press("1");
  await expect(acceptedTime).toHaveText("18:45");
  await page.keyboard.type("753");
  await expect(field).toHaveValue("17:53");
  await expect(acceptedTime).toHaveText("17:53");

  await field.click({ position: { x: 8, y: 7 } });
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowUp");
  await expect(acceptedTime).toHaveText("17:54");

  await field.click({ position: { x: 8, y: 7 } });
  await page.keyboard.press("1");
  await page.getByText("Time", { exact: true }).click();
  await expect(field).toHaveValue("17:54");
  await expect(acceptedTime).toHaveText("17:54");
});
