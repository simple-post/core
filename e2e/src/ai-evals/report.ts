import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One tool call the assistant made. `blocked` means the eval refused it before it reached DEV. */
export interface EvalToolCall {
  name: string;
  input: unknown;
  isError?: boolean;
  blocked?: string;
}

export interface EvalUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** One repetition of one scenario with one provider. */
export interface EvalRun {
  provider: string;
  model: string;
  scenario: string;
  title: string;
  run: number;
  status: "pass" | "fail" | "error" | "skip";
  failures: string[];
  toolCalls: EvalToolCall[];
  usage?: EvalUsage;
  /** Estimated from the model's list price; absent when the model is not in the price table. */
  costUsd?: number;
  stopReason?: string;
  durationMs: number;
  transcript: string;
}

export interface EvalReport {
  generatedAt: string;
  target: string;
  runsPerScenario: number;
  summary: Array<{
    provider: string;
    model: string;
    scenario: string;
    title: string;
    passed: number;
    total: number;
    passRate: number;
    costUsd?: number;
  }>;
  totals: { passed: number; total: number; costUsd?: number; inputTokens: number; outputTokens: number };
  runs: EvalRun[];
}

const SECRET_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g,
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /"(authorization_token|authorization|token|access_token|refresh_token)"\s*:\s*"[^"]+"/g,
];

/** Removes the known secrets and anything shaped like a token. */
export function redact(text: string, secrets: Array<string | null | undefined>): string {
  let out = text;
  for (const secret of secrets) if (secret && secret.length >= 6) out = out.split(secret).join("[redacted]");
  for (const pattern of SECRET_PATTERNS)
    out = out.replace(pattern, (match) =>
      match.startsWith('"') ? match.replace(/:\s*"[^"]+"$/, ': "[redacted]"') : "[redacted]",
    );
  return out;
}

export function summarize(runs: EvalRun[], target: string, runsPerScenario: number): EvalReport {
  const groups = new Map<string, EvalRun[]>();
  for (const run of runs) {
    const key = `${run.provider}\u0000${run.scenario}`;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  const sum = (values: Array<number | undefined>) =>
    values.some((v) => v !== undefined)
      ? Number(values.reduce<number>((a, v) => a + (v ?? 0), 0).toFixed(4))
      : undefined;
  const summary = [...groups.values()].map((group) => {
    const scored = group.filter((r) => r.status !== "skip");
    const passed = scored.filter((r) => r.status === "pass").length;
    return {
      provider: group[0].provider,
      model: group[0].model,
      scenario: group[0].scenario,
      title: group[0].title,
      passed,
      total: scored.length,
      passRate: scored.length ? passed / scored.length : 0,
      costUsd: sum(group.map((r) => r.costUsd)),
    };
  });
  const scored = runs.filter((r) => r.status !== "skip");
  return {
    generatedAt: new Date().toISOString(),
    target,
    runsPerScenario,
    summary,
    totals: {
      passed: scored.filter((r) => r.status === "pass").length,
      total: scored.length,
      costUsd: sum(runs.map((r) => r.costUsd)),
      inputTokens: runs.reduce((a, r) => a + (r.usage?.inputTokens ?? 0), 0),
      outputTokens: runs.reduce((a, r) => a + (r.usage?.outputTokens ?? 0), 0),
    },
    runs,
  };
}

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderHtml(report: EvalReport): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const usd = (n?: number) => (n === undefined ? "n/a" : `$${n.toFixed(4)}`);
  const rows = report.summary
    .map(
      (s) =>
        `<tr class="${s.passRate === 1 ? "pass" : "fail"}"><td>${escape(s.provider)}<div class="id">${escape(s.model)}</div></td><td>${escape(s.title)}<div class="id">${escape(s.scenario)}</div></td><td>${s.passed}/${s.total}</td><td>${pct(s.passRate)}</td><td>${usd(s.costUsd)}</td></tr>`,
    )
    .join("\n");
  const runs = report.runs
    .map((r) => {
      const tools = r.toolCalls.length
        ? r.toolCalls
            .map(
              (t) =>
                `<li>${escape(t.name)}${t.blocked ? ` <b>(blocked: ${escape(t.blocked)})</b>` : t.isError ? " <b>(error)</b>" : ""}</li>`,
            )
            .join("")
        : "<li>none</li>";
      const usage = r.usage ? `${r.usage.inputTokens} in / ${r.usage.outputTokens} out tokens` : "usage n/a";
      return `<details class="${r.status}"><summary><span class="badge">${r.status}</span> ${escape(r.provider)} · ${escape(r.title)} · run ${r.run} · ${(r.durationMs / 1000).toFixed(1)} s · ${usage} · ${usd(r.costUsd)}</summary>
<div class="body">${r.failures.length ? `<p><b>Failures</b></p><ul>${r.failures.map((f) => `<li>${escape(f)}</li>`).join("")}</ul>` : ""}
<p><b>Model</b> ${escape(r.model)}${r.stopReason ? ` · stop reason ${escape(r.stopReason)}` : ""}</p>
<p><b>Tool calls</b></p><ul>${tools}</ul>
<p><b>Transcript excerpt</b></p><pre>${escape(r.transcript)}</pre></div></details>`;
    })
    .join("\n");
  const t = report.totals;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>SimplePost AI evals ${escape(report.generatedAt)}</title>
<style>
body{font:14px/1.5 -apple-system,system-ui,sans-serif;margin:2rem auto;max-width:1100px;padding:0 1rem;color:#1c2330}
h1{font-size:1.4rem}table{border-collapse:collapse;width:100%;margin:1rem 0}
td,th{border-bottom:1px solid #e3e7ee;padding:.45rem .6rem;text-align:left;vertical-align:top}
tr.pass td:nth-child(4){color:#16794c}tr.fail td:nth-child(4){color:#b42318;font-weight:600}
.id{color:#69758a;font-size:12px}details{border:1px solid #e3e7ee;border-radius:8px;margin:.5rem 0}
summary{cursor:pointer;padding:.5rem .75rem}.body{padding:0 .75rem .75rem}
pre{white-space:pre-wrap;background:#f6f8fb;padding:.75rem;border-radius:6px;font-size:12px}
.badge{display:inline-block;min-width:3rem;text-align:center;border-radius:4px;padding:0 .3rem;color:#fff;background:#69758a}
details.pass .badge{background:#16794c}details.fail .badge,details.error .badge{background:#b42318}
</style></head><body>
<h1>SimplePost AI evals</h1>
<p>${escape(report.generatedAt)} · target ${escape(report.target)} · ${report.runsPerScenario} run(s) per scenario · ${t.passed}/${t.total} passed · ${t.inputTokens} in / ${t.outputTokens} out tokens · ${usd(t.costUsd)} (estimated from list prices)</p>
<table><thead><tr><th>Provider</th><th>Scenario</th><th>Passed</th><th>Pass rate</th><th>Cost</th></tr></thead><tbody>
${rows}
</tbody></table>
<h2>Runs</h2>
${runs}
</body></html>
`;
}

/** Writes ai-evals-<timestamp>.json and .html into dir with every secret redacted. Returns the two paths. */
export function writeReport(
  report: EvalReport,
  dir: string,
  secrets: Array<string | null | undefined>,
): { json: string; html: string } {
  mkdirSync(dir, { recursive: true });
  const stamp = report.generatedAt.replace(/[:.]/g, "-");
  const json = join(dir, `ai-evals-${stamp}.json`);
  const html = join(dir, `ai-evals-${stamp}.html`);
  writeFileSync(json, redact(JSON.stringify(report, null, 2), secrets));
  writeFileSync(html, redact(renderHtml(report), secrets));
  return { json, html };
}
