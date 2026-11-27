import { defineTool } from "eve/tools";
import { z } from "zod";
import { describeRef, resolveRun, SAMPLE_REFS, summarize } from "#lib/store.ts";

export default defineTool({
  description:
    "Load a RAG run and return the mean of each metric plus its lowest-scoring rows. `source` is a run reference " +
    `(${SAMPLE_REFS.join(", ")}, or one returned by run_pipeline) or an https URL to a file: a rag-eval snapshot ` +
    "(JSON with rows[].metrics), a JSON array, or JSONL with question, answer, retrieved_contexts and optional ground_truth per row. " +
    "Unscored rows are scored with the keyless lexical evaluator. Set evaluator to judge to re-score with the LLM judge (Ragas-style metrics).",
  inputSchema: z.object({
    source: z.string().min(1),
    evaluator: z.enum(["as_is", "judge"]).default("as_is"),
    lowest: z.number().int().min(0).max(10).default(3).describe("How many of the lowest-scoring rows to list."),
  }),
  label: { start: ({ source }) => `Evaluate ${describeRef(source)}` },
  async execute({ source, evaluator, lowest }, ctx) {
    const ref = evaluator === "judge" && !source.startsWith("judge:") ? `judge:${source}` : source;
    const run = await resolveRun(ref, ctx.abortSignal);
    const ranked = run.rows
      .map((row, index) => {
        const values = Object.values(row.metrics);
        return { index, question: row.question, error: row.error, metrics: row.metrics, mean: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0 };
      })
      .sort((a, b) => a.mean - b.mean)
      .slice(0, lowest)
      .map(({ mean: _mean, ...row }) => row);
    return { ...summarize(run), lowest_rows: ranked };
  },
});
