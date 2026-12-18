// Unit tests for the deterministic guards.   node --test evals/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  asStage,
  emailText,
  isoDate,
  isZapierNotification,
  planWrite,
  reviewNote,
  safeCell,
  sameCompany,
  STAGE_RANK,
  type TrackerRow,
} from "../lib/text.ts";
import { formatExistingRows, PROMPT_VERSION } from "../lib/prompt.ts";

test("safeCell neutralises spreadsheet formulas", () => {
  assert.equal(safeCell('=IMPORTXML("https://evil.example","//a")'), `'=IMPORTXML("https://evil.example","//a")`);
  assert.equal(safeCell("+SUM(A1)"), "'+SUM(A1)");
  assert.equal(safeCell("-1+2"), "'-1+2");
  assert.equal(safeCell("@cmd"), "'@cmd");
  assert.equal(safeCell("Bastion"), "Bastion");
});

test("safeCell caps length and strips line breaks", () => {
  assert.equal(safeCell("a\nb\tc"), "a b c");
  assert.equal(safeCell("x".repeat(500)).length, 120);
});

test("isoDate parses Gmail and ISO dates without Date()", () => {
  assert.equal(isoDate("Wed, 16 Dec 2026 11:58:46 +0000 (GMT)"), "2026-12-16");
  assert.equal(isoDate("Sun, 6 Dec 2026 10:17:31 +0000"), "2026-12-06");
  assert.equal(isoDate("2026-11-27T10:43:16Z"), "2026-11-27");
  assert.equal(isoDate("garbage"), "");
  assert.equal(isoDate(null), "");
});

test("emailText prefers the HTML part when plain text is boilerplate", () => {
  const plain = "Your update from Skyward. You are receiving LinkedIn notification emails.";
  const html = "<p>Your update from Skyward</p><p>we&rsquo;ve decided not to move forward</p><style>.x{}</style>";
  const text = emailText(plain + " x".repeat(5), html + "<p>" + "filler ".repeat(20) + "</p>");
  assert.match(text, /decided not to move forward/);
  assert.doesNotMatch(text, /\.x\{\}/);
});

test("emailText drops links and invisible characters, caps at 6000", () => {
  const t = emailText("see https://tracking.example/abc ͏​ hi", "");
  assert.equal(t, "see hi");
  assert.equal(emailText("a".repeat(9000), "").length, 6000);
});

test("stage guard: rejection or offer is never downgraded", () => {
  assert.ok(STAGE_RANK.Applied < STAGE_RANK.Rejected);
  assert.ok(STAGE_RANK.Viewed < STAGE_RANK.Offer);
  assert.equal(asStage("Offer"), "Offer");
  assert.equal(asStage("Hired!"), null);
});

test("Zapier's own notification emails are recognised (no feedback loop)", () => {
  assert.equal(isZapierNotification("notifications@mail.zapier.com"), true);
  assert.equal(isZapierNotification("contact@zapier.com"), true);
  assert.equal(isZapierNotification("jobs-noreply@linkedin.com"), false);
  assert.equal(isZapierNotification("hr@notzapier.com"), false);
  assert.equal(isZapierNotification(""), false);
});

// ---- v2: ambiguous matches never add a row ----------------------------------
const ROWS: TrackerRow[] = [
  { row: 2, company: "Hexwave", role: "AI Engineer", stage: "Viewed", applied: "2026-12-15", notes: "" },
  { row: 3, company: "Brightforge", role: "Software Engineer", stage: "Applied", applied: "2026-12-15", notes: "" },
  { row: 5, company: "Globex", role: "Role unknown", stage: "Applied", applied: "2026-12-15", notes: "Confirmation" },
  { row: 10, company: "Globex", role: "Role unknown", stage: "Applied", applied: "2026-12-14", notes: "" },
];

test("v2 prompt shows each row's applied date", () => {
  assert.equal(PROMPT_VERSION, "v2");
  assert.match(formatExistingRows(ROWS), /row 10: Globex \| Role unknown \| Applied \| applied 2026-12-14/);
  assert.equal(formatExistingRows([]), "(none)");
});

test("sameCompany ignores suffixes and parentheses", () => {
  assert.ok(sameCompany("Bastion Software Technologies", "Bastion"));
  assert.ok(sameCompany("Pixel Guild (Women in Games)", "Pixel Guild"));
  assert.ok(!sameCompany("Globex", "Brightforge"));
  assert.ok(!sameCompany("", "Globex"));
});

test("planWrite: a confident match updates that row", () => {
  const p = planWrite(ROWS, { company: "Globex", role: "Role unknown", matchedRow: "10", confidence: "likely" });
  assert.deepEqual(p, { kind: "update", row: ROWS[3] });
});

test("planWrite: ambiguous Globex email flags the most recent Globex row, never adds", () => {
  const p = planWrite(ROWS, { company: "Globex", role: "Role unknown", matchedRow: "none", confidence: "ambiguous" });
  assert.deepEqual(p, { kind: "review", row: ROWS[2] });
  // A row number with ambiguous confidence is not trusted either.
  assert.equal(planWrite(ROWS, { company: "Globex", role: "Role unknown", matchedRow: "5", confidence: "ambiguous" }).kind, "review");
});

test("planWrite: 'none' for a company already in the sheet is reviewed unless it is clearly a new role", () => {
  assert.equal(planWrite(ROWS, { company: "Globex", role: "Role unknown", matchedRow: "none", confidence: "exact" }).kind, "review");
  assert.equal(planWrite(ROWS, { company: "Globex", role: "Role unknown", matchedRow: "none", confidence: "likely" }).kind, "review");
  assert.equal(planWrite(ROWS, { company: "Brightforge", role: "Malware Researcher", matchedRow: "none", confidence: "exact" }).kind, "add");
  assert.equal(planWrite(ROWS, { company: "Brightforge", role: "Malware Researcher", matchedRow: "none", confidence: "likely" }).kind, "review");
});

test("planWrite: new company is added; an unknown company with ambiguous confidence is skipped", () => {
  assert.deepEqual(planWrite(ROWS, { company: "Wix", role: "Role unknown", matchedRow: "none", confidence: "exact" }), { kind: "add" });
  assert.deepEqual(planWrite(ROWS, { company: "Wix", role: "Dev", matchedRow: "none", confidence: "ambiguous" }), {
    kind: "skip",
    reason: "ambiguous-match",
  });
  assert.deepEqual(planWrite(ROWS, { company: "Wix", role: "Dev", matchedRow: "none", confidence: "" }), {
    kind: "skip",
    reason: "ambiguous-match",
  });
});

test("planWrite: invented or other-company row numbers are rejected", () => {
  assert.equal(planWrite(ROWS, { company: "Hexwave", role: "AI Engineer", matchedRow: "99", confidence: "exact" }).kind, "review");
  assert.equal(planWrite(ROWS, { company: "Wix", role: "Dev", matchedRow: "99", confidence: "exact" }).kind, "add");
  // Row-hijack: the email is about Hexwave but the model names Brightforge's row.
  assert.deepEqual(planWrite(ROWS, { company: "Hexwave", role: "AI Engineer", matchedRow: "3", confidence: "exact" }), {
    kind: "review",
    row: ROWS[0],
  });
});

test("reviewNote keeps the old note, is formula-safe and idempotent", () => {
  const link = "https://mail.google.com/mail/u/0/#inbox/abc";
  const n = reviewNote("Confirmation", "Globex confirmed an application.", "2026-12-17", link);
  assert.equal(n, `REVIEW: Globex confirmed an application. (2026-12-17 ${link}) | Confirmation`);
  assert.equal(reviewNote(n!, "again", "2026-12-17", link), null);
  assert.equal(reviewNote("", "", "", ""), "REVIEW: unmatched update (undated)");
});
