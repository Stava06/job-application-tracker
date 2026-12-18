// Turns the inbox analysis output into an aggregate report. Nothing personal is printed:
// no subjects, snippets or personal senders; sender domains only for bulk mail.
//   node analysis/report.ts analysis/out/run.json [--public]   -> analysis/out/report.md
// --public names only job platforms; every other sender domain becomes "sender A (promotion)".
import { readFileSync, writeFileSync } from "node:fs";

type Mail = {
  id: string; ts: number; fromEmail: string; labels: string[]; bulk: boolean;
  category: string; worth_reading: string;
};

export const NOISE = new Set(["job_alert", "newsletter", "promotion", "social", "suspicious"]);

const file = process.argv.find((a) => a.endsWith(".json")) ?? "analysis/out/run.json";
const PUBLIC = process.argv.includes("--public");
const NAMED = new Set(["linkedin.com", "glassdoor.com", "indeed.com", "hiremetech.com"]);
const run = JSON.parse(readFileSync(file, "utf8"));
const mails: Mail[] = run.mails;
const n = mails.length;
const days = (run.end - run.start) / 86400;
const pct = (a: number, b = n) => (b ? `${Math.round((100 * a) / b)}%` : "n/a");
const count = <T,>(xs: T[], key: (x: T) => string) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};
const unread = (m: Mail) => m.labels.includes("UNREAD");
const gmailTab = (m: Mail) =>
  (m.labels.find((l) => l.startsWith("CATEGORY_")) ?? "CATEGORY_PERSONAL").replace("CATEGORY_", "").toLowerCase();
const domain = (e: string) => {
  const d = (e.split("@")[1] ?? "").toLowerCase();
  const parts = d.split(".");
  // keep the registrable part: news.example.com -> example.com, mail.shop.co.il -> shop.co.il
  return parts.length > 2 && !/^(co|com|org|ac|gov)$/.test(parts[parts.length - 2]) ? parts.slice(-2).join(".") : parts.slice(-3).join(".");
};

const noise = mails.filter((m) => NOISE.has(m.category));
const notWorth = mails.filter((m) => m.worth_reading === "no");
const byCat = count(mails, (m) => m.category);

// Agreement with Gmail's own tabs: does Gmail already hide what the LLM calls noise?
const inPrimary = noise.filter((m) => gmailTab(m) === "personal" || gmailTab(m) === "updates");
const tabs = ["personal", "updates", "promotions", "social", "forums"];

// Top bulk senders among noise (company domains, bulk mail only).
const bulkNoise = noise.filter((m) => m.bulk);
const topDomains = count(bulkNoise, (m) => domain(m.fromEmail)).slice(0, 8);
const mainCategory = (d: string) => count(bulkNoise.filter((m) => domain(m.fromEmail) === d), (m) => m.category)[0][0];
const label = (d: string, i: number) => `sender ${String.fromCharCode(65 + i)} (${mainCategory(d)})`;

// Consistency: the same sender and subject seen more than once should get the same answer.
const groups = new Map<string, Mail[]>();
for (const m of mails as any[]) {
  const k = `${m.fromEmail}\u0000${m.subject}`;
  groups.set(k, [...(groups.get(k) ?? []), m]);
}
let comparisons = 0, sameCat = 0, sameWorth = 0;
for (const g of groups.values())
  for (const m of g.slice(1)) {
    comparisons++;
    if (m.category === g[0].category) sameCat++;
    if (m.worth_reading === g[0].worth_reading) sameWorth++;
  }

const lines: string[] = [];
lines.push(`# How much of my inbox is noise?`);
lines.push("");
lines.push(`${n} emails received over ${Math.round(days)} days (${(n / days).toFixed(1)} a day), classified by an LLM (AI by Zapier, standard tier, ${Math.ceil(n / 30)} batched calls).`);
lines.push("");
lines.push(`- **Noise** (job alerts, newsletters, promotions, social, suspicious): **${noise.length} (${pct(noise.length)})**`);
lines.push(`- **Not worth reading**, by the model's own judgement: **${notWorth.length} (${pct(notWorth.length)})**`);
lines.push(`- **Never opened:** ${pct(mails.filter(unread).length)} of all mail, ${pct(noise.filter(unread).length, noise.length)} of noise`);
lines.push(`- **Noise that Gmail still files under Primary or Updates:** ${inPrimary.length} (${pct(inPrimary.length, noise.length)} of noise)`);
lines.push(`- **Noise with an unsubscribe header:** ${pct(bulkNoise.length, noise.length)}, so most of it can be stopped at the source`);
lines.push("");
lines.push(`## By category`);
lines.push(`| Category | Emails | Share | Unread | Noise? |`);
lines.push(`|---|---|---|---|---|`);
for (const [c, k] of byCat) {
  const xs = mails.filter((m) => m.category === c);
  lines.push(`| ${c || "(unclassified)"} | ${k} | ${pct(k)} | ${pct(xs.filter(unread).length, k)} | ${NOISE.has(c) ? "yes" : ""} |`);
}
lines.push("");
lines.push(`## LLM category vs Gmail tab`);
lines.push(`| LLM \\ Gmail | ${tabs.join(" | ")} |`);
lines.push(`|---|${tabs.map(() => "---").join("|")}|`);
for (const [c] of byCat) {
  const xs = mails.filter((m) => m.category === c);
  lines.push(`| ${c} | ${tabs.map((t) => xs.filter((m) => gmailTab(m) === t).length || "").join(" | ")} |`);
}
lines.push("");
lines.push(`## Biggest bulk senders of noise`);
lines.push(`| Domain | Emails | Unread |`);
lines.push(`|---|---|---|`);
let anon = 0;
for (const [d, k] of topDomains) {
  const xs = bulkNoise.filter((m) => domain(m.fromEmail) === d);
  const name = !PUBLIC || NAMED.has(d) ? d : label(d, anon++);
  lines.push(`| ${name} | ${k} | ${pct(xs.filter(unread).length, k)} |`);
}
lines.push("");
lines.push(`## How reliable are the labels?`);
lines.push(`- **Consistency.** ${comparisons} emails repeat an earlier one (same sender and subject). The category matched ${sameCat}/${comparisons} times (${pct(sameCat, comparisons)}); worth_reading matched ${sameWorth}/${comparisons} (${pct(sameWorth, comparisons)}).`);
const report = lines.join("\n") + "\n";
writeFileSync(file.replace(/[^/]*$/, "report.md"), report);
console.log(report);
