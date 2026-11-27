export const METRICS = {
  faithfulness: "faithfulness",
  answerRelevancy: "answer_relevancy",
  contextPrecision: "context_precision",
  contextRecall: "context_recall",
  recallAtK: "recall_at_k",
  mrr: "mrr",
} as const;

export type Stage = "retrieval" | "generation" | "other";

export const STAGE_BY_METRIC: Record<string, Stage> = {
  context_recall: "retrieval",
  context_precision: "retrieval",
  recall_at_k: "retrieval",
  mrr: "retrieval",
  faithfulness: "generation",
  answer_relevancy: "generation",
};

/** One question as the RAG pipeline answered it. */
export interface EvalRow {
  question: string;
  answer?: string | null;
  retrieved_contexts: string[];
  ground_truth?: string | null;
  error?: string | null;
  abstained?: boolean;
  reference_contexts?: string[];
}

export interface RowScore {
  question: string;
  answer: string | null;
  retrieved_contexts: string[];
  ground_truth: string | null;
  metrics: Record<string, number>;
  error: string | null;
}

/** A scored run. Same JSON shape as a `rag-eval eval -o` snapshot. */
export interface Run {
  run_id: string;
  label?: string | null;
  evaluator: string;
  means: Record<string, number>;
  error_count: number;
  rows: RowScore[];
  /** Pipeline settings that produced the run, when Rag Doctor ran it. */
  config?: Record<string, unknown>;
}

export const round = (value: number, places = 4): number => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};

export function computeMeans(rows: RowScore[]): Record<string, number> {
  const buckets = new Map<string, number[]>();
  for (const row of rows) {
    if (row.error) continue;
    for (const [name, value] of Object.entries(row.metrics)) {
      const bucket = buckets.get(name) ?? [];
      bucket.push(value);
      buckets.set(name, bucket);
    }
  }
  const means: Record<string, number> = {};
  for (const [name, values] of buckets) {
    means[name] = round(values.reduce((sum, value) => sum + value, 0) / values.length, 6);
  }
  return means;
}

export function clip(text: string | null | undefined, max = 800): string | null {
  if (text == null) return null;
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}
