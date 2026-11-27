import { clip, round, STAGE_BY_METRIC, type RowScore, type Run, type Stage } from "./types.ts";

export const DEFAULT_THRESHOLD = 0.05;

export interface MetricDelta {
  metric: string;
  stage: Stage;
  baseline: number;
  head: number;
  delta: number;
  dropped: boolean;
}

export interface RegressionReport {
  passed: boolean;
  threshold: number;
  deltas: MetricDelta[];
  baseline_errors: number;
  head_errors: number;
  errors_increased: boolean;
}

export function compareRuns(baseline: Run, head: Run, threshold = DEFAULT_THRESHOLD): RegressionReport {
  const deltas: MetricDelta[] = Object.keys(baseline.means)
    .sort()
    .map((metric) => {
      const before = baseline.means[metric] ?? 0;
      const after = head.means[metric] ?? 0;
      return {
        metric,
        stage: STAGE_BY_METRIC[metric] ?? "other",
        baseline: before,
        head: after,
        delta: round(after - before, 6),
        // A drop of exactly the threshold passes; the epsilon absorbs float error (0.9 - 0.85).
        dropped: before - after > threshold + 1e-9,
      };
    });
  // Means skip errored rows, so more errors than the baseline is a regression too.
  const errorsIncreased = head.error_count > baseline.error_count;
  return {
    passed: !deltas.some((item) => item.dropped) && !errorsIncreased,
    threshold,
    deltas,
    baseline_errors: baseline.error_count,
    head_errors: head.error_count,
    errors_increased: errorsIncreased,
  };
}

export type RowPair = [RowScore | null, RowScore | null];

/** Match rows by question text, in head order. Unmatched baseline rows come last. */
export function pairRows(baseline: RowScore[], head: RowScore[]): RowPair[] {
  const byQuestion = new Map<string, number[]>();
  baseline.forEach((row, index) => {
    const key = row.question.trim();
    byQuestion.set(key, [...(byQuestion.get(key) ?? []), index]);
  });
  const used = new Set<number>();
  const pairs: RowPair[] = head.map((right) => {
    const index = byQuestion.get(right.question.trim())?.shift();
    if (index === undefined) return [null, right];
    used.add(index);
    return [baseline[index]!, right];
  });
  baseline.forEach((left, index) => {
    if (!used.has(index)) pairs.push([left, null]);
  });
  return pairs;
}

export interface RowDrop {
  index: number;
  question: string;
  metric: string;
  baseline: number;
  head: number;
  drop: number;
}

export function worstRowDrops(
  baseline: RowScore[],
  head: RowScore[],
  options: { metric?: string; limit?: number } = {},
): RowDrop[] {
  const drops: RowDrop[] = [];
  pairRows(baseline, head).forEach(([left, right], index) => {
    if (!left || !right) return;
    const names = options.metric
      ? [options.metric]
      : [...new Set([...Object.keys(left.metrics), ...Object.keys(right.metrics)])].sort();
    for (const name of names) {
      const before = left.metrics[name];
      const after = right.metrics[name];
      if (before === undefined || after === undefined) continue;
      const drop = round(before - after, 6);
      if (drop > 0) drops.push({ index, question: right.question, metric: name, baseline: before, head: after, drop });
    }
  });
  drops.sort((a, b) => b.drop - a.drop || a.index - b.index);
  return drops.slice(0, options.limit ?? 8);
}

export interface RowEvidence {
  index: number;
  question: string;
  ground_truth: string | null;
  metrics: Record<string, { baseline: number | null; head: number | null }>;
  baseline_answer: string | null;
  head_answer: string | null;
  baseline_context_count: number;
  head_context_count: number;
  lost_contexts: string[];
  gained_contexts: string[];
}

const MAX_CONTEXTS = 4;

export function rowEvidence(index: number, baseline: RowScore, head: RowScore): RowEvidence {
  const before = new Set(baseline.retrieved_contexts);
  const after = new Set(head.retrieved_contexts);
  const metrics: RowEvidence["metrics"] = {};
  for (const name of [...new Set([...Object.keys(baseline.metrics), ...Object.keys(head.metrics)])].sort()) {
    metrics[name] = { baseline: baseline.metrics[name] ?? null, head: head.metrics[name] ?? null };
  }
  return {
    index,
    question: head.question || baseline.question,
    ground_truth: clip(head.ground_truth ?? baseline.ground_truth),
    metrics,
    baseline_answer: clip(baseline.answer),
    head_answer: clip(head.answer),
    baseline_context_count: baseline.retrieved_contexts.length,
    head_context_count: head.retrieved_contexts.length,
    lost_contexts: baseline.retrieved_contexts.filter((text) => !after.has(text)).slice(0, MAX_CONTEXTS).map((text) => clip(text) ?? ""),
    gained_contexts: head.retrieved_contexts.filter((text) => !before.has(text)).slice(0, MAX_CONTEXTS).map((text) => clip(text) ?? ""),
  };
}

export interface FailureGroup {
  stage: Stage;
  metrics: string[];
  rows: { index: number; question: string; worst_drop: number }[];
}

/** Group failing means by pipeline stage and attach the rows that dropped most. */
export function triage(report: RegressionReport, baseline: RowScore[], head: RowScore[], limit = 5): FailureGroup[] {
  const groups: FailureGroup[] = [];
  for (const stage of ["retrieval", "generation", "other"] as const) {
    const failing = report.deltas.filter((item) => item.dropped && item.stage === stage);
    if (failing.length === 0) continue;
    const worst = new Map<number, { question: string; drop: number }>();
    for (const item of failing) {
      for (const drop of worstRowDrops(baseline, head, { metric: item.metric, limit: head.length })) {
        const seen = worst.get(drop.index);
        if (!seen || drop.drop > seen.drop) worst.set(drop.index, { question: drop.question, drop: drop.drop });
      }
    }
    const rows = [...worst.entries()]
      .sort((a, b) => b[1].drop - a[1].drop || a[0] - b[0])
      .slice(0, limit)
      .map(([index, value]) => ({ index, question: value.question, worst_drop: value.drop }));
    if (rows.length > 0) groups.push({ stage, metrics: failing.map((item) => item.metric), rows });
  }
  return groups;
}
