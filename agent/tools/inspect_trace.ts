import { defineTool } from "eve/tools";
import { z } from "zod";
import { answerQuestion } from "#lib/demo-rag.ts";
import { storedTrace } from "#lib/run-state.ts";
import { describeRef, fetchText, parseDemoRef, resolveRun } from "#lib/store.ts";
import { analyzeTrace, parseTrace } from "#lib/trace.ts";

export default defineTool({
  description:
    "Read the execution trace of one question and name the step where the answer was lost. Returns each span " +
    "(retriever, prompt assembly, model call) with timing and a summary, structural findings, and a verdict: " +
    "retrieval (the fact was never retrieved), context_assembly (retrieved but not passed to the model), " +
    "generation (the model saw it and did not say it), error, or none. " +
    "Pass `run` + `index` for a demo pipeline run, or `source` (https URL to OTLP JSON or OpenInference spans) with `ground_truth` for your own trace. " +
    "Demo runs (demo:...) have traces, and so do run:... references whose summary shows `traces` above 0. sample:* snapshots and URL run files never do.",
  inputSchema: z.object({
    run: z.string().optional().describe("A demo run reference (demo:...) from run_pipeline."),
    index: z.number().int().min(0).optional().describe("Row index in that run."),
    source: z.string().optional().describe("https URL of a trace file."),
    ground_truth: z.string().optional().describe("The expected answer. Needed for a verdict on an external trace."),
  }),
  label: { start: ({ run, index, source }) => (source ? `Inspect trace ${describeRef(source)}` : `Inspect trace of row ${index} in ${describeRef(run ?? "")}`) },
  async execute({ run, index, source, ground_truth }, ctx) {
    if (source) {
      const report = analyzeTrace(parseTrace(JSON.parse(await fetchText(source, ctx.abortSignal))), { groundTruth: ground_truth });
      return { source, ...report };
    }
    if (!run || index === undefined) throw new Error("Pass either `source`, or both `run` and `index`.");
    const base = run.startsWith("judge:") ? run.slice("judge:".length) : run;
    if (base.startsWith("run:")) {
      const row = (await resolveRun(base, ctx.abortSignal)).rows[index];
      if (!row) throw new Error(`Row ${index} does not exist in ${run}.`);
      const stored = storedTrace(base, index);
      if (stored) {
        return { run, index, question: row.question, ground_truth: row.ground_truth, answer: row.answer, ...(stored as object) };
      }
    }
    if (!base.startsWith("demo:")) {
      // Not an error: these runs simply have no trace to read.
      return {
        run,
        index,
        trace_available: false,
        reason: "This run has no stored trace. Demo runs (demo:...) always have one; a run:... has one when the pipeline endpoint returned a `trace`.",
        next: "Use row_detail for this row, or pass `source` with the URL of a trace exported from your tracing backend.",
      };
    }
    const row = (await resolveRun(base, ctx.abortSignal)).rows[index];
    if (!row) throw new Error(`Row ${index} does not exist in ${run}.`);
    const config = parseDemoRef(base);
    const { trace } = answerQuestion(row.question, config, row.ground_truth);
    return { run, index, question: row.question, ground_truth: row.ground_truth, answer: row.answer, config, ...analyzeTrace(parseTrace(trace), { groundTruth: ground_truth ?? row.ground_truth }) };
  },
});
