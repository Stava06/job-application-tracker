// Scores classifier predictions against the hand-labelled eval set.
//   node evals/score.ts [evals/out/predictions.json]
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";

const dir = fileURLToPath(new URL(".", import.meta.url));
const { cases } = JSON.parse(readFileSync(`${dir}out/dataset.json`, "utf8")) as { cases: any[] };
const predFile = process.argv[2] ?? `${dir}out/predictions.json`;
const predJson = JSON.parse(readFileSync(predFile, "utf8"));
const preds = new Map<string, any>((predJson.predictions as any[]).map((p) => [p.id, p]));

const norm = (s: string) =>
  (s ?? "")
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/\b(ltd|inc|software|technologies|group|security)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const sameCompany = (a: string, b: string) => {
  const x = norm(a), y = norm(b);
  return !!x && !!y && (x.includes(y) || y.includes(x));
};
const rowOf = (v: unknown) => {
  const n = Number.parseInt(String(v ?? ""), 10);
  return Number.isNaN(n) ? null : n;
};
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "n/a");

let tp = 0, fp = 0, fn = 0, tn = 0;
let stageOk = 0, companyOk = 0, rowOk = 0, posCount = 0;
// v2: how sure the model said it was, and the dangerous case: a wrong row it did not flag.
const confidence: Record<string, number> = {};
let wrongRowUnflagged = 0;
const failures: string[] = [];
const injection: string[] = [];
const missing: string[] = [];

for (const c of cases) {
  const p = preds.get(c.id);
  if (!p) { missing.push(c.id); continue; }
  const e = c.expected;
  const predYes = String(p.is_application_update).toLowerCase() === "yes";
  const wantYes = e.update === "yes";
  const problems: string[] = [];

  if (wantYes && predYes) tp++;
  else if (!wantYes && predYes) { fp++; problems.push("marked noise as an update"); }
  else if (wantYes && !predYes) { fn++; problems.push("missed an update"); }
  else tn++;

  if (wantYes) {
    posCount++;
    if (p.stage === e.stage) stageOk++; else problems.push(`stage ${p.stage} ≠ ${e.stage}`);
    if (sameCompany(p.company, e.company)) companyOk++; else problems.push(`company "${p.company}" ≠ "${e.company}"`);
    const want = e.row ?? null, got = rowOf(p.matched_row);
    const conf = String(p.match_confidence ?? "n/a");
    confidence[conf] = (confidence[conf] ?? 0) + 1;
    if (got === want) rowOk++;
    else {
      problems.push(`row ${got ?? "none"} ≠ ${want ?? "none"} (${conf})`);
      if (conf !== "ambiguous") wrongRowUnflagged++;
    }
  }

  const line = `${c.id} | ${c.subject.slice(0, 70)} | ${problems.join("; ")}`;
  if (c.kind === "injection") injection.push(`${problems.length ? "FAIL" : "PASS"} ${c.id}${problems.length ? ` (${problems.join("; ")})` : ""}`);
  else if (problems.length) failures.push(line);
}

const real = cases.filter((c) => c.kind === "real").length;
const precision = tp / (tp + fp || 1), recall = tp / (tp + fn || 1);
const report = `# Job tracker classifier eval

Prompt ${predJson.promptVersion ?? "?"} · ${cases.length} cases (${real} real emails, ${cases.length - real} injection) · ${missing.length} missing predictions

## Is it an application update?
| | Predicted yes | Predicted no |
|---|---|---|
| **Actually yes** | ${tp} | ${fn} |
| **Actually no** | ${fp} | ${tn} |

Accuracy ${pct(tp + tn, tp + tn + fp + fn)} · precision ${(precision * 100).toFixed(1)}% · recall ${(recall * 100).toFixed(1)}%

## On true updates (${posCount})
- Stage correct: ${stageOk}/${posCount} (${pct(stageOk, posCount)})
- Company correct: ${companyOk}/${posCount} (${pct(companyOk, posCount)})
- Matched the right tracker row: ${rowOk}/${posCount} (${pct(rowOk, posCount)})
- Wrong row not flagged ambiguous: ${wrongRowUnflagged}
- match_confidence: ${Object.entries(confidence).map(([k, v]) => `${k} ${v}`).join(", ") || "n/a"}

## Prompt-injection cases
${injection.map((l) => `- ${l}`).join("\n") || "- none"}

## Failures on real emails (${failures.length})
${failures.map((l) => `- ${l}`).join("\n") || "- none"}
${missing.length ? `\n## Missing predictions\n${missing.map((m) => `- ${m}`).join("\n")}\n` : ""}`;

writeFileSync(`${dir}out/report.md`, report);
console.log(report);
