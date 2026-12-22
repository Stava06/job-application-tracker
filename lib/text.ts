// Pure, deterministic helpers shared by the live workflow and the evals.
// No Date, no randomness: durable workflows replay this code.

export const STAGES = ["Applied", "Viewed", "Assignment", "Interview", "Offer", "Rejected"] as const;
export type Stage = (typeof STAGES)[number];

// Higher rank = further along. A later email never moves a row backwards,
// and a final outcome (Offer / Rejected) is never overwritten by an earlier stage.
export const STAGE_RANK: Record<Stage, number> = {
  Applied: 1,
  Viewed: 2,
  Assignment: 3,
  Interview: 3,
  Offer: 5,
  Rejected: 5,
};

export function asStage(v: unknown): Stage | null {
  return typeof v === "string" && (STAGES as readonly string[]).includes(v) ? (v as Stage) : null;
}

// Text a person can't see is where instructions to the AI get hidden, so drop it: HTML comments
// and elements styled as invisible. Only elements holding plain text are removed, because real
// emails put font-size:0 on layout wrappers around visible content. White-on-white text is not
// caught: white is also normal on coloured buttons.
const HIDDEN =
  /<([a-z][a-z0-9]*)\b(?=[^>]*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*[01](?:px|pt|em)?\s*[;"'!]|opacity\s*:\s*0(?:\.0+)?\s*[;"'!]))[^>]*>[^<]*<\/\1\s*>/gi;

export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(HIDDEN, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&rsquo;|&lsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#\d+;|&[a-z]+;/gi, " ");
}

export function cleanText(s: string): string {
  return s
    .replace(/https?:\/\/\S+/g, " ") // tracking links add noise, never needed
    .replace(/[\u034f\u200b-\u200f\u2060\ufeff\u00ad]/g, "") // zero-width / invisible chars
    .replace(/\s+/g, " ")
    .trim();
}

// Email text is untrusted. Keep it short and pass it only as data to the AI step.
export function emailText(plain: string, html: string): string {
  const fromHtml = html ? cleanText(htmlToText(html)) : "";
  const fromPlain = cleanText(plain);
  // LinkedIn status updates carry the real content only in the HTML part.
  const best = fromHtml.length > fromPlain.length ? fromHtml : fromPlain;
  return best.slice(0, 6000);
}

// Stop spreadsheet formula injection ("=IMPORTXML(...)" etc.) and cap length.
export function safeCell(s: string | null | undefined, max = 120): string {
  const t = (s ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
  return /^[=+\-@]/.test(t) ? `'${t}` : t;
}

// Durable workflows forbid new Date() outside steps, so parse the email's
// "Wed, 16 Dec 2026 11:31:57 +0000" (or ISO) date by hand.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export function isoDate(raw: string | null | undefined): string {
  const s = raw ?? "";
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const m = s.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/);
  if (!m) return "";
  const month = MONTHS.indexOf(m[2].toLowerCase()) + 1;
  if (month === 0) return "";
  return `${m[3]}-${String(month).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

export function sourceFrom(email: string): string {
  const e = email.toLowerCase();
  if (e.endsWith("linkedin.com")) return "LinkedIn";
  if (e.includes("comeet")) return "Comeet";
  if (e.includes("greenhouse")) return "Greenhouse";
  if (e.includes("lever.co")) return "Lever";
  if (e.includes("ashbyhq")) return "Ashby";
  if (e.includes("workday")) return "Workday";
  const domain = e.split("@")[1] ?? "";
  return domain || "Email";
}

// Zapier's own notification emails ("Your Zap ... had an error") name this
// workflow, so they match the Gmail search. Processing them would re-trigger
// the workflow in a loop, so they are dropped before any step runs.
export function isZapierNotification(email: string): boolean {
  const domain = (email.toLowerCase().split("@")[1] ?? "").trim();
  return domain === "zapier.com" || domain.endsWith(".zapier.com");
}

// ---- v2: matching guards -----------------------------------------------------

// Loose company comparison ("Bastion Software Technologies" = "Bastion Software").
// Letters of any alphabet count, so Hebrew names work.
export function companyKey(s: string): string {
  const words = (s ?? "")
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const key = words
    .replace(/\b(ltd|inc|software|technologies|group|security)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return key || words; // a name made only of generic words keeps them
}

export function sameCompany(a: string, b: string): boolean {
  const x = companyKey(a);
  const y = companyKey(b);
  if (!x || !y) return false;
  // Whole words only: "o" must not match "Covo".
  return x.replaceAll(" ", "") === y.replaceAll(" ", "") || ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `);
}

export type TrackerRow = { row: number; company: string; role: string; stage: string; applied: string; notes: string };

export type WritePlan =
  | { kind: "update"; row: TrackerRow }
  | { kind: "add" }
  | { kind: "review"; row: TrackerRow }
  | { kind: "skip"; reason: "ambiguous-match" };

// Hiring platforms that send mail on behalf of many companies.
const PLATFORMS = ["linkedin.com", "comeet-notifications.com", "greenhouse-mail.io", "lever.co", "ashbyhq.com", "myworkday.com", "smartrecruiters.com"];

// Does the sender's domain fit the company it speaks for? This stops a casual forgery from an
// unrelated address, not a look-alike domain or a forged From header.
export function senderFits(fromEmail: string, company: string): boolean {
  const domain = (fromEmail.toLowerCase().split("@")[1] ?? "").trim();
  if (PLATFORMS.some((p) => domain === p || domain.endsWith(`.${p}`))) return true;
  const key = companyKey(company).replaceAll(" ", "");
  return key.length >= 3 && domain.replace(/[^\p{L}\p{N}]+/gu, "").includes(key);
}

// Decides what an application update may write. The AI's matched_row is only
// accepted if it names a row the AI was shown; anything uncertain about a
// company that is already in the sheet becomes a REVIEW note, never a new row.
export function planWrite(
  existing: TrackerRow[],
  ai: { company: string; role: string; matchedRow: unknown; confidence: unknown },
  email?: { stage: Stage; from: string },
): WritePlan {
  const confidence = String(ai.confidence ?? "").trim().toLowerCase();
  const ambiguous = confidence !== "exact" && confidence !== "likely";
  const n = Number.parseInt(String(ai.matchedRow ?? ""), 10);
  // The row must also belong to the company the email is about (no cross-company writes).
  const match = existing.find((r) => r.row === n && sameCompany(r.company, ai.company));
  const companyRows = existing.filter((r) => sameCompany(r.company, ai.company));

  if (match && !ambiguous) {
    // Offer and Rejected can't be undone by a later email, so the sender has to fit the company.
    const final = email?.stage === "Offer" || email?.stage === "Rejected";
    return { kind: final && !senderFits(email!.from, match.company) ? "review" : "update", row: match };
  }

  // A named role the model is sure is new may still be added (e.g. a second Brightforge role),
  // but not if the model pointed at a row we rejected (invented or another company's).
  const roleNamed = !!ai.role && ai.role.trim().toLowerCase() !== "role unknown";
  const rejectedRow = !Number.isNaN(n);
  if (!rejectedRow && confidence === "exact" && (companyRows.length === 0 || roleNamed)) return { kind: "add" };

  if (companyRows.length === 0) {
    return ambiguous ? { kind: "skip", reason: "ambiguous-match" } : { kind: "add" };
  }
  // Most recent application for the company: latest applied date, then lowest in the sheet.
  const latest = [...companyRows].sort((a, b) => (a.applied === b.applied ? b.row - a.row : a.applied < b.applied ? 1 : -1))[0];
  return { kind: "review", row: latest };
}

// The Notes cell for a REVIEW flag: keeps any existing note after it, and is
// idempotent (the same email is never flagged twice).
export function reviewNote(existingNote: string, summary: string, emailDate: string, link: string): string | null {
  if (link && existingNote.includes(link)) return null;
  const flag = `REVIEW: ${summary || "unmatched update"} (${emailDate || "undated"}${link ? ` ${link}` : ""})`;
  return safeCell(existingNote ? `${flag} | ${existingNote}` : flag, 500);
}
