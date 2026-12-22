import { defineDurable } from "@zapier/zapier-durable";
import { createZapierSdk } from "@zapier/zapier-sdk";
import { z } from "zod";
import {
  asStage,
  emailText,
  isoDate,
  isZapierNotification,
  planWrite,
  reviewNote,
  safeCell,
  sourceFrom,
  STAGE_RANK,
  type TrackerRow,
} from "./lib/text.ts";
import { classifyInputs, formatExistingRows } from "./lib/prompt.ts";
import { SHEETS_CONNECTION, SPREADSHEET_ID, WORKSHEET_ID } from "./lib/config.ts";

const sdk = createZapierSdk();

// ---- Fixed configuration ----------------------------------------------------
const SHEETS_APP = "GlobexSheetsV2CLIAPI";
// Your sheet: copy lib/config.example.ts to lib/config.ts and fill it in.

// ---- Trigger input (Gmail "New Email Matching Search") ----------------------
const Party = z
  .object({
    name: z.string().nullable().optional(),
    email: z.string().nullable().optional(),
  })
  .loose();

const InputSchema = z
  .object({
    message_id: z.string().nullable().optional(),
    thread_id: z.string().nullable().optional(),
    message_url: z.string().nullable().optional(),
    subject: z.string().nullable().optional(),
    date: z.string().nullable().optional(),
    from: Party.nullable().optional(),
    body_plain: z.string().nullable().optional(),
    body_html: z.string().nullable().optional(),
  })
  .loose();

// ---- Workflow ---------------------------------------------------------------
const workflow = defineDurable({
  name: "job-application-tracker",
  inputSchema: InputSchema,
  run: async (ctx, rawInput) => {
    const input = InputSchema.parse(rawInput);

    const subject = input.subject ?? "";
    const fromEmail = input.from?.email ?? "";
    const fromName = input.from?.name ?? "";

    // 0. Ignore Zapier's own emails before reading the sheet or calling the AI.
    if (isZapierNotification(fromEmail)) {
      return { skipped: true, reason: "zapier-notification", subject };
    }

    const text = emailText(input.body_plain ?? "", input.body_html ?? "");
    const emailDate = isoDate(input.date);
    const link = input.message_url ?? "";

    // 1. Read the tracker so the AI can match this email to an existing row.
    const sheet = await ctx.step("read-tracker-rows", async () =>
      sdk.runAction({
        appKey: SHEETS_APP,
        actionType: "search",
        actionKey: "get_many_rows",
        connection: SHEETS_CONNECTION,
        inputs: {
          spreadsheet: SPREADSHEET_ID,
          worksheet: WORKSHEET_ID,
          range: "A:H",
          row_count: 1500,
          output_format: "rows",
          first_row: 2,
        },
      }),
    );

    const rawRows = (sheet.data?.[0] as { rows?: unknown } | undefined)?.rows;
    const rows: string[][] = Array.isArray(rawRows)
      ? rawRows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")) : []))
      : [];
    // Sheet row number = index + 2 (row 1 is the header).
    const existing: TrackerRow[] = rows
      .map((r, i) => ({
        row: i + 2,
        company: r[0] ?? "",
        role: r[1] ?? "",
        stage: r[2] ?? "",
        applied: isoDate(r[3] ?? ""),
        notes: r[7] ?? "",
      }))
      .filter((r) => r.company);

    // 2. AI classification. Prompt-only: no tools, so the email cannot make it act.
    const ai = await ctx.step("classify-email", async () =>
      sdk.runAction({
        appKey: "AICLIAPI",
        actionType: "write",
        actionKey: "get_completion",
        inputs: classifyInputs(
          { from: `${fromName} <${fromEmail}>`, subject, date: emailDate, text },
          formatExistingRows(existing),
        ),
      }),
    );

    const out = (ai.data?.[0] ?? {}) as Record<string, unknown>;
    const isUpdate = String(out.is_application_update ?? "").toLowerCase() === "yes";
    const stage = asStage(out.stage);
    const company = safeCell(String(out.company ?? ""));
    const role = safeCell(String(out.role ?? "")) || "Role unknown";
    const summary = safeCell(String(out.summary ?? ""), 200);

    if (!isUpdate || !stage || !company) {
      return { skipped: true, reason: "not-an-application-update", subject };
    }

    // Only accept a row number the AI was actually shown, for the same company, with
    // a confident match. Uncertain matches on a known company never add a row.
    const plan = planWrite(
      existing,
      { company, role, matchedRow: out.matched_row, confidence: out.match_confidence },
      { stage, from: fromEmail },
    );

    if (plan.kind === "skip") {
      return { skipped: true, reason: plan.reason, company, subject };
    }

    if (plan.kind === "review") {
      const note = reviewNote(plan.row.notes, summary, emailDate, link);
      if (!note) {
        return { skipped: true, reason: "already-flagged", row: plan.row.row };
      }
      // 3c. Ambiguous match, or a final stage from an unexpected sender: flag the row for a human,
      // change nothing else.
      await ctx.step("flag-row-for-review", async () =>
        sdk.runAction({
          appKey: SHEETS_APP,
          actionType: "write",
          actionKey: "update_row",
          connection: SHEETS_CONNECTION,
          inputs: {
            spreadsheet: SPREADSHEET_ID,
            worksheet: WORKSHEET_ID,
            row: String(plan.row.row),
            "COL$H": note,
          },
        }),
      );
      return { action: "flagged-for-review", row: plan.row.row, company, stage };
    }

    if (plan.kind === "update") {
      const match = plan.row;
      const current = asStage(match.stage);
      if (current && STAGE_RANK[stage] < STAGE_RANK[current]) {
        return { skipped: true, reason: "older-stage", row: match.row, current, incoming: stage };
      }

      // 3a. Update the existing row (stage, last update, link, note).
      await ctx.step("update-tracker-row", async () =>
        sdk.runAction({
          appKey: SHEETS_APP,
          actionType: "write",
          actionKey: "update_row",
          connection: SHEETS_CONNECTION,
          inputs: {
            spreadsheet: SPREADSHEET_ID,
            worksheet: WORKSHEET_ID,
            row: String(match.row),
            "COL$C": stage,
            "COL$E": emailDate,
            "COL$G": link,
            "COL$H": summary,
          },
        }),
      );
      return { action: "updated", row: match.row, company: match.company, role: match.role, stage };
    }

    // 3b. New application: add a row.
    await ctx.step("add-tracker-row", async () =>
      sdk.runAction({
        appKey: SHEETS_APP,
        actionType: "write",
        actionKey: "add_row",
        connection: SHEETS_CONNECTION,
        inputs: {
          spreadsheet: SPREADSHEET_ID,
          worksheet: WORKSHEET_ID,
          "COL$A": company,
          "COL$B": role,
          "COL$C": stage,
          "COL$D": emailDate,
          "COL$E": emailDate,
          "COL$F": safeCell(sourceFrom(fromEmail)),
          "COL$G": link,
          "COL$H": summary,
        },
      }),
    );
    return { action: "added", company, role, stage };
  },
});

export default workflow;
