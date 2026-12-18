// Zapier eval workflow (manual, never published): runs the production classifier
// on a slice of the eval set and returns the raw predictions. No sheet access.
// Uploaded as workflow.ts next to lib/text.ts, lib/prompt.ts and lib/cases.ts.
import { defineDurable } from "@zapier/zapier-durable";
import { createZapierSdk } from "@zapier/zapier-sdk";
import { z } from "zod";
import { classifyInputs, formatExistingRows, PROMPT_VERSION } from "./lib/prompt.ts";
import { CASES, EXISTING_ROWS } from "./lib/cases.ts";

const sdk = createZapierSdk();

// A slice ({start, count}), specific cases ({ids}), or cases passed in the input
// ({cases}, same shape as lib/cases.ts) so a small rerun needs no re-upload.
// At most 25 AI runs per call.
const Case = z.object({ id: z.string(), from: z.string(), subject: z.string(), date: z.string(), text: z.string() });
const InputSchema = z.object({
  start: z.number().int().min(0).nullable().optional(),
  count: z.number().int().min(1).max(25).nullable().optional(),
  ids: z.array(z.string()).min(1).max(25).nullable().optional(),
  cases: z.array(Case).min(1).max(25).nullable().optional(),
});

const workflow = defineDurable({
  name: "job-tracker-evals",
  inputSchema: InputSchema,
  run: async (ctx, rawInput) => {
    const { start, count, ids, cases } = InputSchema.parse(rawInput);
    const existing = formatExistingRows(EXISTING_ROWS);
    const first = start ?? 0;
    const slice = cases
      ? cases
      : ids
        ? CASES.filter((c) => ids.includes(c.id))
        : CASES.slice(first, first + (count ?? 25));

    const predictions = await Promise.all(
      slice.map(async (c) => {
        const res = await ctx.step(`classify-${c.id}`, async () =>
          sdk.runAction({
            appKey: "AICLIAPI",
            actionType: "write",
            actionKey: "get_completion",
            inputs: classifyInputs({ from: c.from, subject: c.subject, date: c.date, text: c.text }, existing),
          }),
        );
        const out = (res.data?.[0] ?? {}) as Record<string, unknown>;
        const { _agent_meta, ...fields } = out;
        return { id: c.id, ...fields };
      }),
    );

    return { promptVersion: PROMPT_VERSION, start: ids || cases ? null : first, ids: ids ?? cases?.map((c) => c.id) ?? null, count: slice.length, total: CASES.length, predictions };
  },
});

export default workflow;
