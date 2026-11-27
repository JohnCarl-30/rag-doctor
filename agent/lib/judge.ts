import { z } from "zod";
import { round, type EvalRow, type RowScore } from "./types.ts";

/**
 * LLM-judge scores that follow the Ragas definitions:
 *   faithfulness       supported answer claims / all answer claims
 *   context_recall     ground-truth statements found in the contexts / all statements
 *   context_precision  mean precision@k over the ranks of the relevant contexts
 *   answer_relevancy   how directly the answer addresses the question (rubric, 0 to 1)
 * Ragas computes answer relevancy with embeddings; this uses a rubric instead, so
 * that one metric is not comparable with Ragas numbers.
 */
const Verdict = z.object({
  answer_claims: z.array(z.object({ claim: z.string(), supported_by_context: z.boolean() })).describe("Every factual claim in the answer, and whether the contexts support it."),
  ground_truth_statements: z.array(z.object({ statement: z.string(), found_in_context: z.boolean() })).describe("Every statement in the ground truth, and whether the contexts contain it. Empty when there is no ground truth."),
  context_relevant: z.array(z.boolean()).describe("One entry per context, in order: is it useful for reaching the ground truth?"),
  answer_relevancy: z.number().min(0).max(1).describe("1 = answers exactly what was asked, 0.5 = partly or with padding, 0 = off topic or evasive."),
});

const SYSTEM = `You grade one answer from a retrieval-augmented system. Judge only from the text given.
Break the answer and the ground truth into short standalone statements before judging them.
A claim is supported only when a context states it; outside knowledge does not count.`;

/**
 * The judge calls Anthropic directly with ANTHROPIC_API_KEY, like the agent itself.
 * RAG_DOCTOR_JUDGE_MODEL picks the model: a bare Anthropic id (e.g. "claude-haiku-5-5"),
 * or "provider/model" to route through Vercel AI Gateway instead.
 */
async function judgeModel() {
  const configured = process.env.RAG_DOCTOR_JUDGE_MODEL?.trim();
  if (configured?.includes("/")) return configured;
  const { anthropic } = await import("eve/models/anthropic");
  return configured ? anthropic(configured) : anthropic();
}

const ratio = (hits: number, total: number): number => (total === 0 ? 0 : round(hits / total));

export function scoresFromVerdict(verdict: z.infer<typeof Verdict>, row: EvalRow): Record<string, number> {
  const metrics: Record<string, number> = {};
  if (!row.abstained) {
    metrics.faithfulness = ratio(verdict.answer_claims.filter((claim) => claim.supported_by_context).length, verdict.answer_claims.length);
    metrics.answer_relevancy = round(verdict.answer_relevancy);
  }
  if (row.ground_truth?.trim()) {
    const statements = verdict.ground_truth_statements;
    metrics.context_recall = ratio(statements.filter((item) => item.found_in_context).length, statements.length);
    const relevant = verdict.context_relevant.slice(0, row.retrieved_contexts.length);
    let hits = 0;
    let sum = 0;
    relevant.forEach((isRelevant, index) => {
      if (!isRelevant) return;
      hits += 1;
      sum += hits / (index + 1);
    });
    metrics.context_precision = hits === 0 ? 0 : round(sum / hits);
  }
  return metrics;
}

async function judgeRow(row: EvalRow, signal?: AbortSignal): Promise<RowScore> {
  const base = { question: row.question, answer: row.answer ?? null, retrieved_contexts: row.retrieved_contexts, ground_truth: row.ground_truth ?? null };
  if (row.error) return { ...base, metrics: {}, error: row.error };
  try {
    const { generateText, Output } = await import("ai");
    const contexts = row.retrieved_contexts.map((context, index) => `[Context ${index + 1}]\n${context.slice(0, 4000)}`).join("\n\n");
    const result = await generateText({
      model: await judgeModel(),
      system: SYSTEM,
      prompt: `Question: ${row.question}\n\nGround truth: ${row.ground_truth ?? "(none)"}\n\nAnswer: ${row.answer ?? ""}\n\n${contexts || "(no contexts retrieved)"}`,
      output: Output.object({ schema: Verdict }),
      abortSignal: signal,
    });
    return { ...base, metrics: scoresFromVerdict(result.output, row), error: null };
  } catch (error) {
    return { ...base, metrics: {}, error: `judge: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300) };
  }
}

export const JUDGE_ROW_CAP = 100;

export async function scoreRowsWithJudge(rows: EvalRow[], signal?: AbortSignal, concurrency = 4): Promise<RowScore[]> {
  if (rows.length > JUDGE_ROW_CAP) throw new Error(`The judge scores at most ${JUDGE_ROW_CAP} rows per run; this run has ${rows.length}.`);
  const scored = new Array<RowScore>(rows.length);
  let next = 0;
  const worker = async () => {
    while (next < rows.length) {
      const index = next++;
      scored[index] = await judgeRow(rows[index]!, signal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, worker));
  if (scored.every((row) => row.error)) throw new Error(`The judge failed on every row. First error: ${scored[0]?.error}`);
  return scored;
}
