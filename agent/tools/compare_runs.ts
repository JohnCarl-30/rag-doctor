import { defineTool } from "eve/tools";
import { z } from "zod";
import { compareRuns, DEFAULT_THRESHOLD, triage } from "#lib/compare.ts";
import { resolveRun } from "#lib/store.ts";

export default defineTool({
  description:
    "Compare a head run against a baseline run. A metric fails when its mean dropped by more than `threshold`. " +
    "Returns every metric with its pipeline stage (retrieval or generation), whether the gate passed, and for each failing stage " +
    "the rows that dropped most. Row indexes it returns are valid for row_detail and inspect_trace.",
  inputSchema: z.object({
    baseline: z.string().min(1).describe("Run reference of the known-good run."),
    head: z.string().min(1).describe("Run reference of the run under test."),
    threshold: z.number().min(0).max(1).default(DEFAULT_THRESHOLD),
    rows_per_stage: z.number().int().min(1).max(10).default(5),
  }),
  label: { start: ({ baseline, head }) => `Compare ${head} against ${baseline}` },
  async execute({ baseline, head, threshold, rows_per_stage }, ctx) {
    const [before, after] = await Promise.all([resolveRun(baseline, ctx.abortSignal), resolveRun(head, ctx.abortSignal)]);
    if (before.evaluator !== after.evaluator) {
      throw new Error(`Runs were scored by different evaluators (${before.evaluator} vs ${after.evaluator}); their numbers are not comparable. Re-score one of them.`);
    }
    const report = compareRuns(before, after, threshold);
    return { baseline, head, evaluator: after.evaluator, ...report, failing_stages: triage(report, before.rows, after.rows, rows_per_stage) };
  },
});
