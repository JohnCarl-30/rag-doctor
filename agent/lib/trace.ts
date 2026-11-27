import { groundTruthRank } from "./lexical.ts";
import { intersectionSize, tokenize } from "./tokens.ts";
import { clip } from "./types.ts";

export type SpanKind = "CHAIN" | "RETRIEVER" | "RERANKER" | "LLM" | "EMBEDDING" | "TOOL" | "AGENT" | "UNKNOWN";
type AttributeValue = string | number | boolean;

export interface Span {
  id: string;
  parentId: string | null;
  name: string;
  kind: SpanKind;
  startMs: number;
  durationMs: number;
  status: "ok" | "error";
  statusMessage: string | null;
  attributes: Record<string, AttributeValue>;
}

export interface Trace {
  traceId: string;
  spans: Span[];
}

const KINDS = new Set<SpanKind>(["CHAIN", "RETRIEVER", "RERANKER", "LLM", "EMBEDDING", "TOOL", "AGENT"]);

function inferKind(name: string, attributes: Record<string, AttributeValue>, declared?: unknown): SpanKind {
  const explicit = String(attributes["openinference.span.kind"] ?? declared ?? "").toUpperCase();
  if (KINDS.has(explicit as SpanKind)) return explicit as SpanKind;
  const operation = String(attributes["gen_ai.operation.name"] ?? "").toLowerCase();
  if (operation === "chat" || operation === "text_completion" || operation === "generate_content") return "LLM";
  if (operation === "embeddings") return "EMBEDDING";
  if (operation === "execute_tool") return "TOOL";
  const lowered = name.toLowerCase();
  if (/rerank/.test(lowered)) return "RERANKER";
  if (/retriev|vector.?search|similarity/.test(lowered)) return "RETRIEVER";
  if (/embed/.test(lowered)) return "EMBEDDING";
  if (/llm|chat|completion|generat/.test(lowered)) return "LLM";
  return "UNKNOWN";
}

/** OTLP JSON encodes attributes as [{ key, value: { stringValue | intValue | ... } }]. */
function flattenAttributes(raw: unknown): Record<string, AttributeValue> {
  const out: Record<string, AttributeValue> = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const key = item?.key;
      const value = item?.value;
      if (typeof key !== "string" || value == null) continue;
      if (typeof value !== "object") out[key] = value as AttributeValue;
      else if ("stringValue" in value) out[key] = String(value.stringValue);
      else if ("intValue" in value) out[key] = Number(value.intValue);
      else if ("doubleValue" in value) out[key] = Number(value.doubleValue);
      else if ("boolValue" in value) out[key] = Boolean(value.boolValue);
    }
    return out;
  }
  // Nested objects (Phoenix exports) flatten to dotted keys.
  const walk = (value: unknown, prefix: string): void => {
    if (value == null) return;
    if (typeof value === "object") {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        walk(child, prefix ? `${prefix}.${key}` : key);
      }
    } else if (prefix) {
      out[prefix] = value as AttributeValue;
    }
  };
  walk(raw, "");
  return out;
}

function toMs(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === "number") return value > 1e14 ? value / 1e6 : value;
  const text = String(value);
  if (/^\d+$/.test(text)) return Number(BigInt(text) / 1000n) / 1000; // nanoseconds
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function normalizeSpan(raw: any): Span {
  const attributes = flattenAttributes(raw.attributes);
  const start = toMs(raw.startTimeUnixNano ?? raw.start_time ?? raw.startTime);
  const end = toMs(raw.endTimeUnixNano ?? raw.end_time ?? raw.endTime);
  const code = raw.status?.code ?? raw.status_code ?? raw.status;
  const isError = code === 2 || /error/i.test(String(code ?? ""));
  const name = String(raw.name ?? "span");
  return {
    id: String(raw.spanId ?? raw.span_id ?? raw.context?.span_id ?? raw.id ?? ""),
    parentId: (raw.parentSpanId ?? raw.parent_span_id ?? raw.parent_id ?? null) || null,
    name,
    kind: inferKind(name, attributes, raw.span_kind),
    startMs: start,
    durationMs: Math.max(0, Math.round((end - start) * 1000) / 1000),
    status: isError ? "error" : "ok",
    statusMessage: raw.status?.message ?? raw.status_message ?? null,
    attributes,
  };
}

/** Accepts OTLP JSON (`resourceSpans`), `{ spans: [...] }`, or a bare array of spans. */
export function parseTrace(payload: unknown): Trace {
  let raw: any[] = [];
  const data = payload as any;
  if (Array.isArray(data)) raw = data;
  else if (Array.isArray(data?.resourceSpans)) {
    raw = data.resourceSpans.flatMap((resource: any) =>
      (resource.scopeSpans ?? []).flatMap((scope: any) => scope.spans ?? []),
    );
  } else if (Array.isArray(data?.spans)) raw = data.spans;
  else if (Array.isArray(data?.data)) raw = data.data;
  if (raw.length === 0) throw new Error("No spans found. Expected OTLP JSON (resourceSpans), { spans: [...] }, or an array of spans.");
  const spans = raw.map(normalizeSpan).sort((a, b) => a.startMs - b.startMs);
  const traceId = String(raw[0]?.traceId ?? raw[0]?.trace_id ?? raw[0]?.context?.trace_id ?? "unknown");
  return { traceId, spans };
}

export interface RetrievedDoc {
  rank: number;
  id: string | null;
  score: number | null;
  content: string;
}

function indexed(attributes: Record<string, AttributeValue>, pattern: RegExp): Map<number, Record<string, AttributeValue>> {
  const items = new Map<number, Record<string, AttributeValue>>();
  for (const [key, value] of Object.entries(attributes)) {
    const match = pattern.exec(key);
    if (!match) continue;
    const index = Number(match[1]);
    items.set(index, { ...(items.get(index) ?? {}), [match[2]!]: value });
  }
  return items;
}

export function retrievedDocs(span: Span): RetrievedDoc[] {
  const docs = indexed(span.attributes, /^(?:retrieval|reranker\.output)\.documents\.(\d+)\.document\.(.+)$/);
  return [...docs.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, doc]) => ({
      rank: index + 1,
      id: doc.id == null ? null : String(doc.id),
      score: doc.score == null ? null : Number(doc.score),
      content: String(doc.content ?? ""),
    }));
}

export function llmInput(span: Span): string {
  const messages = indexed(span.attributes, /^llm\.input_messages\.(\d+)\.message\.(content)$/);
  if (messages.size > 0) return [...messages.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => String(m.content)).join("\n");
  const genAi = indexed(span.attributes, /^gen_ai\.prompt\.(\d+)\.(content)$/);
  if (genAi.size > 0) return [...genAi.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => String(m.content)).join("\n");
  return String(span.attributes["input.value"] ?? span.attributes["gen_ai.input.messages"] ?? "");
}

export function llmOutput(span: Span): string {
  const a = span.attributes;
  return String(
    a["llm.output_messages.0.message.content"] ?? a["gen_ai.completion.0.content"] ?? a["output.value"] ?? a["gen_ai.output.messages"] ?? "",
  );
}

export interface Finding {
  severity: "high" | "medium" | "info";
  span: string;
  message: string;
}

export interface TraceReport {
  trace_id: string;
  total_ms: number;
  steps: {
    name: string;
    kind: SpanKind;
    ms: number;
    status: string;
    summary: string;
  }[];
  findings: Finding[];
  verdict: {
    failing_step: string | null;
    stage: "retrieval" | "context_assembly" | "generation" | "error" | "none" | "unknown";
    reason: string;
  };
}

const coverage = (truth: Set<string>, text: string): number =>
  truth.size === 0 ? 0 : intersectionSize(truth, tokenize(text)) / truth.size;

const COVERED = 0.5;

/**
 * Did the expected fact reach the model input? The question itself usually repeats words
 * of the answer, so word overlap with the whole prompt proves nothing. When the retrieved
 * document is known, look for its sentence that carries the fact instead.
 */
function reachedModel(truthText: string, truth: Set<string>, doc: string | null, prompt: string): boolean {
  if (!doc) return coverage(truth, prompt) >= COVERED;
  const sentences = doc.split(/\n+|(?<=[.!?])\s+/).map((sentence) => sentence.trim()).filter(Boolean);
  let best = "";
  let bestScore = 0;
  for (const sentence of sentences) {
    const score = coverage(truth, sentence);
    if (score > bestScore) (best = sentence), (bestScore = score);
  }
  if (!best) return coverage(truth, prompt) >= COVERED;
  if (prompt.includes(best) || prompt.includes(truthText)) return true;
  // The prompt may reflow whitespace.
  const flat = prompt.replace(/\s+/g, " ");
  return flat.includes(best.replace(/\s+/g, " "));
}

/**
 * Walk a RAG trace step by step and name the first step where the answer was lost.
 * With a ground truth it follows the fact through the pipeline: retrieved, then
 * passed to the model, then present in the output.
 */
export function analyzeTrace(trace: Trace, options: { groundTruth?: string | null } = {}): TraceReport {
  const findings: Finding[] = [];
  const spans = trace.spans;
  const start = Math.min(...spans.map((span) => span.startMs));
  const end = Math.max(...spans.map((span) => span.startMs + span.durationMs));
  const retriever = [...spans].reverse().find((span) => span.kind === "RERANKER" && retrievedDocs(span).length > 0)
    ?? spans.find((span) => span.kind === "RETRIEVER");
  const llm = [...spans].reverse().find((span) => span.kind === "LLM");
  const docs = retriever ? retrievedDocs(retriever) : [];
  const prompt = llm ? llmInput(llm) : "";
  const output = llm ? llmOutput(llm) : "";

  const steps = spans.map((span) => {
    let summary = "";
    if (span.kind === "RETRIEVER" || span.kind === "RERANKER") {
      const found = retrievedDocs(span);
      summary = `${found.length} documents` + (found.length ? `; top: ${clip(found[0]!.content.split("\n")[0], 70)} (score ${found[0]!.score ?? "n/a"})` : "");
    } else if (span.kind === "LLM") {
      const a = span.attributes;
      const promptTokens = a["llm.token_count.prompt"] ?? a["gen_ai.usage.input_tokens"];
      const completionTokens = a["llm.token_count.completion"] ?? a["gen_ai.usage.output_tokens"];
      summary = `model ${a["llm.model_name"] ?? a["gen_ai.request.model"] ?? "unknown"}; input ${llmInput(span).length} chars` +
        (promptTokens != null ? ` (${promptTokens} tokens)` : "") + `; output ${llmOutput(span).length} chars` +
        (completionTokens != null ? ` (${completionTokens} tokens)` : "");
    } else {
      summary = clip(String(span.attributes["output.value"] ?? span.attributes["input.value"] ?? ""), 100) ?? "";
    }
    return { name: span.name, kind: span.kind, ms: span.durationMs, status: span.status, summary };
  });

  for (const span of spans) {
    if (span.status === "error") {
      findings.push({ severity: "high", span: span.name, message: `Span failed${span.statusMessage ? `: ${span.statusMessage}` : "."}` });
    }
  }
  if (retriever && docs.length === 0) {
    findings.push({ severity: "high", span: retriever.name, message: "Retriever returned no documents." });
  }
  if (llm && docs.length > 0) {
    const missing = docs.filter((doc) => {
      const body = doc.content.trim();
      if (!body) return false;
      const probes = [body.slice(0, 60), body.slice(-60)];
      return !probes.every((probe) => prompt.includes(probe));
    });
    if (missing.length > 0) {
      findings.push({
        severity: "medium",
        span: llm.name,
        message: `${missing.length} of ${docs.length} retrieved documents are missing or cut short in the model input (ranks ${missing.map((doc) => doc.rank).join(", ")}).`,
      });
    }
  }
  if (llm) {
    const finish = String(llm.attributes["llm.finish_reason"] ?? llm.attributes["gen_ai.response.finish_reasons"] ?? "");
    if (/length|max_tokens/i.test(finish)) {
      findings.push({ severity: "medium", span: llm.name, message: `Model output was cut off (finish reason: ${finish}).` });
    }
    if (!output.trim()) findings.push({ severity: "high", span: llm.name, message: "Model returned an empty output." });
  }
  const scores = docs.map((doc) => doc.score).filter((score): score is number => score != null);
  if (scores.length >= 2 && scores[0]! > 0 && (scores[0]! - scores[1]!) / scores[0]! < 0.05) {
    findings.push({ severity: "info", span: retriever!.name, message: `Top two retrieval scores are within 5% (${scores[0]} vs ${scores[1]}), so the ranking is fragile.` });
  }
  const slowest = [...spans].filter((span) => span.parentId).sort((a, b) => b.durationMs - a.durationMs)[0];
  if (slowest && end - start > 0 && slowest.durationMs / (end - start) > 0.6 && end - start > 1000) {
    findings.push({ severity: "info", span: slowest.name, message: `Takes ${Math.round((slowest.durationMs / (end - start)) * 100)}% of the trace time (${slowest.durationMs} ms).` });
  }

  let verdict: TraceReport["verdict"];
  const failed = spans.find((span) => span.status === "error");
  const truthText = options.groundTruth?.trim();
  if (failed) {
    verdict = { failing_step: failed.name, stage: "error", reason: `The ${failed.name} span raised an error, so later steps ran on bad or missing input.` };
  } else if (!truthText) {
    const top = findings.find((finding) => finding.severity !== "info");
    verdict = top
      ? { failing_step: top.span, stage: "unknown", reason: `${top.message} Pass ground_truth to confirm where the answer was lost.` }
      : { failing_step: null, stage: "unknown", reason: "No structural problem found. Pass ground_truth to follow the expected fact through the pipeline." };
  } else {
    const truth = tokenize(truthText);
    const rank = groundTruthRank(docs.map((doc) => doc.content), truthText);
    if (retriever && rank === null) {
      verdict = {
        failing_step: retriever.name,
        stage: "retrieval",
        reason: `None of the ${docs.length} retrieved documents contains the expected fact, so the model never saw it.`,
      };
    } else if (llm && !reachedModel(truthText, truth, rank ? docs[rank - 1]!.content : null, prompt)) {
      const between = retriever
        ? spans.filter((span) => span.startMs >= retriever.startMs && span.startMs <= llm.startMs && span !== retriever && span !== llm && span.parentId)
        : [];
      verdict = {
        failing_step: between.at(-1)?.name ?? llm.name,
        stage: "context_assembly",
        reason: `The expected fact was retrieved at rank ${rank ?? "?"} but is not in the model input. It was dropped or cut between retrieval and generation.`,
      };
    } else if (llm && coverage(truth, output) < COVERED) {
      verdict = {
        failing_step: llm.name,
        stage: "generation",
        reason: `The expected fact reached the model input${rank ? ` (retrieved at rank ${rank})` : ""} but the output does not state it.`,
      };
    } else {
      verdict = { failing_step: null, stage: "none", reason: "The expected fact was retrieved, passed to the model, and stated in the output." };
    }
  }

  return { trace_id: trace.traceId, total_ms: Math.round((end - start) * 1000) / 1000, steps, findings, verdict };
}
