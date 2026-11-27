import { defineTool } from "eve/tools";
import { z } from "zod";
import { pairRows, rowEvidence } from "#lib/compare.ts";
import { resolveRun } from "#lib/store.ts";

export default defineTool({
  description:
    "Show one question side by side in two runs: the expected answer, both answers, every metric before and after, " +
    "and which retrieved contexts the head run lost or gained. `index` comes from compare_runs.",
  inputSchema: z.object({
    baseline: z.string().min(1),
    head: z.string().min(1),
    index: z.number().int().min(0),
  }),
  label: { start: ({ index }) => `Read row ${index}` },
  async execute({ baseline, head, index }, ctx) {
    const [before, after] = await Promise.all([resolveRun(baseline, ctx.abortSignal), resolveRun(head, ctx.abortSignal)]);
    const pairs = pairRows(before.rows, after.rows);
    const pair = pairs[index];
    if (!pair) throw new Error(`Row ${index} does not exist; the runs pair into ${pairs.length} rows (0 to ${pairs.length - 1}).`);
    const [left, right] = pair;
    if (!left || !right) throw new Error(`Row ${index} exists in only one of the runs, so there is nothing to compare.`);
    return rowEvidence(index, left, right);
  },
});
