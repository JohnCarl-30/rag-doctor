import { defineTool } from "eve/tools";
import { z } from "zod";
import { compareRuns, DEFAULT_THRESHOLD, triage } from "#lib/compare.ts";
import { describeRef, pipelineOf, resolveRun } from "#lib/store.ts";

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
  label: { start: ({ baseline, head }) => `Compare ${describeRef(head)} against ${describeRef(baseline)}` },
  async execute({ baseline, head, threshold, rows_per_stage }, ctx) {
    const [from, to] = [pipelineOf(baseline), pipelineOf(head)];
    if (from !== to && from !== "external" && to !== "external") {
      throw new Error(
        `The baseline comes from ${from} and the head from ${to}. They are different pipelines, so a comparison would not measure the change. ` +
          "For a demo head, create the baseline with run_pipeline using the settings the pipeline had before (omit every setting for the defaults).",
      );
    }
    const [before, after] = await Promise.all([resolveRun(baseline, ctx.abortSignal), resolveRun(head, ctx.abortSignal)]);
    if (before.evaluator !== after.evaluator) {
      throw new Error(`Runs were scored by different evaluators (${before.evaluator} vs ${after.evaluator}); their numbers are not comparable. Re-score one of them.`);
    }
    const report = compareRuns(before, after, threshold);
    if (before.run_id === after.run_id) {
      throw new Error(
        "The baseline and the head are the same run, so the comparison would pass by definition. Restoring every setting is a rollback, not a tested fix: " +
          "report it as the fallback, and test the changed settings one at a time to find which one matters.",
      );
    }
    const uncompared = Object.keys(after.means).filter((metric) => !(metric in before.means));
    return {
      baseline,
      head,
      evaluator: after.evaluator,
      ...report,
      ...(uncompared.length > 0 ? { warning: `Not compared, because the baseline has no value for them: ${uncompared.join(", ")}.` } : {}),
      failing_stages: triage(report, before.rows, after.rows, rows_per_stage),
    };
  },
});
