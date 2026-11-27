import { defineTool } from "eve/tools";
import { z } from "zod";
import { DEFAULT_CONFIG } from "#lib/demo-rag.ts";
import { buildRun, scoreRowLexical } from "#lib/lexical.ts";
import { assertAllowedUrl, loadGolden, newRunId, resolveRun, runDemo, saveRun, summarize, toEvalRow } from "#lib/store.ts";
import type { EvalRow } from "#lib/types.ts";

export default defineTool({
  description:
    "Run the RAG pipeline over a golden question set and score every answer. Returns a run reference and the mean of each metric. " +
    "With no `url`, runs the built-in Nimbus demo pipeline with the given settings; omitted settings keep their defaults " +
    `(${JSON.stringify(DEFAULT_CONFIG)}). With \`url\`, POSTs {"question", "config"} for each golden question to that endpoint, ` +
    'which must reply {"answer", "retrieved_contexts"}. Use this to test a fix: change one setting, rerun, then compare_runs.',
  inputSchema: z.object({
    top_k: z.number().int().min(1).max(10).optional().describe("Passages the retriever returns."),
    title_boost: z.boolean().optional().describe("Count query terms that appear in the article title twice."),
    chunking: z.enum(["article", "paragraph"]).optional().describe("Index whole articles or single paragraphs."),
    context_char_limit: z.number().int().min(0).optional().describe("Cut the assembled context to this many characters; 0 = no limit."),
    max_sentences: z.number().int().min(1).max(6).optional().describe("Sentences the generator may quote."),
    url: z.string().optional().describe("HTTP endpoint of your own RAG pipeline. The settings above are sent to it as `config`."),
    golden: z.string().optional().describe("https URL of your own golden set: a JSON array, JSONL, or CSV with `question` and `ground_truth` columns. Omit for the 40 bundled Nimbus questions. Use the same golden set for every run you compare."),
    evaluator: z.enum(["lexical", "judge"]).default("lexical").describe("lexical = keyless token overlap; judge = LLM judge with Ragas-style metrics (slower, costs tokens)."),
  }),
  label: { start: (input) => (input.url ? `Run pipeline at ${input.url}` : `Run demo pipeline (${Object.entries(input).filter(([key]) => key !== "evaluator").map(([key, value]) => `${key}=${value}`).join(", ") || "defaults"})`) },
  async execute({ url, evaluator, golden, ...overrides }, ctx) {
    const questions = await loadGolden(golden, ctx.abortSignal);
    const settings = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined));
    let ref: string;
    if (!url) {
      ref = runDemo({ ...DEFAULT_CONFIG, ...settings }, golden ? { source: golden, rows: questions } : undefined).run_id;
    } else {
      const endpoint = assertAllowedUrl(url);
      const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
      if (process.env.RAG_DOCTOR_SUT_TOKEN) headers.authorization = `Bearer ${process.env.RAG_DOCTOR_SUT_TOKEN}`;
      const rows: EvalRow[] = [];
      for (const item of questions) {
        try {
          const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ question: item.question, config: settings }), signal: ctx.abortSignal, redirect: "error" });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const row = toEvalRow({ ...(await response.json() as Record<string, unknown>), question: item.question, ground_truth: item.ground_truth });
          if (!row.answer?.trim()) throw new Error("response has no answer");
          rows.push(row);
        } catch (error) {
          ctx.abortSignal.throwIfAborted();
          rows.push({ question: item.question, ground_truth: item.ground_truth, retrieved_contexts: [], error: `pipeline: ${error instanceof Error ? error.message : String(error)}` });
        }
      }
      ref = saveRun(buildRun(rows.map(scoreRowLexical), { run_id: newRunId(), evaluator: "lexical", label: endpoint.hostname, config: { ...settings, ...(golden ? { golden } : {}) } }));
    }
    if (evaluator === "judge") ref = `judge:${ref}`;
    return summarize(await resolveRun(ref, ctx.abortSignal));
  },
});

