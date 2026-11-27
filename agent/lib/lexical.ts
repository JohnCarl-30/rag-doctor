import { overlap, tokenize, intersectionSize } from "./tokens.ts";
import { computeMeans, round, type EvalRow, type RowScore, type Run } from "./types.ts";

// Without labels, a passage counts as relevant when it holds at least this share of
// the ground-truth tokens.
const GROUND_TRUTH_COVERAGE = 0.5;

const normalize = (text: string): string => text.toLowerCase().split(/\s+/).filter(Boolean).join(" ");

/** 1-based rank of the first retrieved context that covers the ground truth, or null. */
export function groundTruthRank(contexts: string[], groundTruth: string): number | null {
  const wanted = tokenize(groundTruth);
  if (wanted.size === 0) return null;
  for (const [index, context] of contexts.entries()) {
    if (intersectionSize(wanted, tokenize(context)) / wanted.size >= GROUND_TRUTH_COVERAGE) {
      return index + 1;
    }
  }
  return null;
}

export function retrievalMetrics(row: EvalRow): Record<string, number> {
  const references = (row.reference_contexts ?? []).filter((ref) => ref.trim());
  let recall: number;
  let firstRank: number | null = null;
  if (references.length > 0) {
    const normalized = row.retrieved_contexts.map(normalize);
    let found = 0;
    for (const reference of references) {
      const rank = normalized.findIndex((context) => context.includes(normalize(reference)));
      if (rank >= 0) {
        found += 1;
        firstRank = firstRank === null ? rank + 1 : Math.min(firstRank, rank + 1);
      }
    }
    recall = found / references.length;
  } else if (row.ground_truth?.trim()) {
    firstRank = groundTruthRank(row.retrieved_contexts, row.ground_truth);
    recall = firstRank === null ? 0 : 1;
  } else {
    return {};
  }
  return { recall_at_k: round(recall), mrr: firstRank === null ? 0 : round(1 / firstRank) };
}

/**
 * Token-overlap scores. Keyless and deterministic, so the same run always gets the
 * same numbers. Matches the `lexical` evaluator of rag-eval-harness.
 */
export function scoreRowLexical(row: EvalRow): RowScore {
  const base = {
    question: row.question,
    answer: row.answer ?? null,
    retrieved_contexts: row.retrieved_contexts,
    ground_truth: row.ground_truth ?? null,
  };
  if (row.error) return { ...base, metrics: {}, error: row.error };
  const answer = tokenize(row.answer ?? "");
  const question = tokenize(row.question);
  const context = tokenize(row.retrieved_contexts.join("\n"));
  const metrics: Record<string, number> = {};
  if (!row.abstained) {
    metrics.faithfulness = overlap(context, answer);
    metrics.answer_relevancy = overlap(answer, question);
  }
  if (row.ground_truth?.trim()) {
    const truth = tokenize(row.ground_truth);
    metrics.context_precision = overlap(truth, context);
    metrics.context_recall = overlap(context, truth);
  }
  Object.assign(metrics, retrievalMetrics(row));
  return { ...base, metrics, error: null };
}

export function buildRun(
  rows: RowScore[],
  meta: { run_id: string; evaluator: string; label?: string | null; config?: Record<string, unknown> },
): Run {
  return {
    ...meta,
    means: computeMeans(rows),
    error_count: rows.filter((row) => row.error).length,
    rows,
  };
}
