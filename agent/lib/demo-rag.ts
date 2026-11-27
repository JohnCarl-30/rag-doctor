import corpus from "./data/corpus.json" with { type: "json" };
import { tokenize } from "./tokens.ts";
import type { EvalRow } from "./types.ts";

/**
 * A small keyless RAG pipeline over the Nimbus help-center articles. It exists so
 * Rag Doctor can change a setting, rerun, and measure the effect without a model key.
 * Retrieval is IDF-weighted term overlap; generation is extractive.
 */
export interface DemoConfig {
  /** How many passages the retriever returns. */
  top_k: number;
  /** Count a query term in the article title twice. */
  title_boost: boolean;
  /** Index whole articles or single paragraphs. */
  chunking: "article" | "paragraph";
  /** Cut the assembled context to this many characters. 0 means no limit. */
  context_char_limit: number;
  /** Sentences the extractive generator may quote. */
  max_sentences: number;
}

export const DEFAULT_CONFIG: DemoConfig = {
  top_k: 3,
  title_boost: true,
  chunking: "article",
  context_char_limit: 0,
  max_sentences: 2,
};

export const WEAK_CONFIG: DemoConfig = { ...DEFAULT_CONFIG, top_k: 1, title_boost: false };

interface Passage {
  id: string;
  title: string;
  text: string;
  titleTokens: Set<string>;
  tokens: Set<string>;
}

function buildIndex(chunking: DemoConfig["chunking"]): { passages: Passage[]; idf: Map<string, number> } {
  const passages: Passage[] = [];
  for (const article of corpus) {
    const parts = chunking === "article" ? [article.body] : article.body.split(/\n\n+/);
    parts.forEach((part, index) => {
      const text = `${article.title}\n\n${part}`;
      passages.push({
        id: chunking === "article" ? article.id : `${article.id}#${index + 1}`,
        title: article.title,
        text,
        titleTokens: tokenize(article.title),
        tokens: tokenize(text),
      });
    });
  }
  const frequency = new Map<string, number>();
  for (const passage of passages) {
    for (const token of passage.tokens) frequency.set(token, (frequency.get(token) ?? 0) + 1);
  }
  const idf = new Map<string, number>();
  for (const [token, count] of frequency) idf.set(token, Math.log(1 + passages.length / count));
  return { passages, idf };
}

const indexes = new Map<string, ReturnType<typeof buildIndex>>();
function indexFor(chunking: DemoConfig["chunking"]) {
  let index = indexes.get(chunking);
  if (!index) indexes.set(chunking, (index = buildIndex(chunking)));
  return index;
}

interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: { key: string; value: Record<string, unknown> }[];
  status: { code: number };
}

const attribute = (key: string, value: string | number | boolean) => ({
  key,
  value: typeof value === "string" ? { stringValue: value } : typeof value === "boolean" ? { boolValue: value } : Number.isInteger(value) ? { intValue: value } : { doubleValue: value },
});

function hex(seed: string, length: number): string {
  let hash = 2166136261;
  let out = "";
  for (let round = 0; out.length < length; round += 1) {
    for (const char of `${seed}:${round}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
    out += hash.toString(16).padStart(8, "0");
  }
  return out.slice(0, length);
}

export interface DemoAnswer {
  row: EvalRow;
  /** OTLP JSON with OpenInference attributes, as an exporter would send it. */
  trace: { resourceSpans: { resource: object; scopeSpans: { scope: object; spans: OtlpSpan[] }[] }[] };
}

export function answerQuestion(question: string, config: DemoConfig, groundTruth?: string | null): DemoAnswer {
  const { passages, idf } = indexFor(config.chunking);
  const traceId = hex(`${question}|${JSON.stringify(config)}`, 32);
  const spans: OtlpSpan[] = [];
  const origin = BigInt(Date.now()) * 1_000_000n;
  const clock = () => origin + BigInt(Math.round(performance.now() * 1e6));
  const record = <T>(name: string, kind: string, parent: string | undefined, run: (set: (key: string, value: string | number | boolean) => void) => T): T => {
    const attributes = [attribute("openinference.span.kind", kind)];
    const spanId = hex(`${traceId}:${name}`, 16);
    const start = clock();
    const result = run((key, value) => attributes.push(attribute(key, value)));
    spans.push({ traceId, spanId, ...(parent ? { parentSpanId: parent } : {}), name, startTimeUnixNano: String(start), endTimeUnixNano: String(clock()), attributes, status: { code: 1 } });
    return result;
  };
  const rootId = hex(`${traceId}:rag.query`, 16);
  const rootStart = clock();
  const query = tokenize(question);

  const hits = record("retrieve", "RETRIEVER", rootId, (set) => {
    set("input.value", question);
    set("retrieval.top_k", config.top_k);
    const ranked = passages
      .map((passage) => {
        let score = 0;
        for (const token of query) {
          if (passage.tokens.has(token)) score += idf.get(token) ?? 0;
          if (config.title_boost && passage.titleTokens.has(token)) score += idf.get(token) ?? 0;
        }
        return { passage, score: Math.round(score * 1e4) / 1e4 };
      })
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score || a.passage.id.localeCompare(b.passage.id))
      .slice(0, config.top_k);
    ranked.forEach((hit, index) => {
      set(`retrieval.documents.${index}.document.id`, hit.passage.id);
      set(`retrieval.documents.${index}.document.score`, hit.score);
      set(`retrieval.documents.${index}.document.content`, hit.passage.text);
    });
    return ranked;
  });

  const context = record("build_prompt", "CHAIN", rootId, (set) => {
    const joined = hits.map((hit) => hit.passage.text).join("\n\n---\n\n");
    const limited = config.context_char_limit > 0 ? joined.slice(0, config.context_char_limit) : joined;
    set("input.value", `${hits.length} documents, ${joined.length} chars`);
    set("output.value", `${limited.length} chars`);
    set("rag.context.char_limit", config.context_char_limit);
    set("rag.context.truncated", limited.length < joined.length);
    return limited;
  });

  const answer = record("generate", "LLM", rootId, (set) => {
    set("llm.model_name", "extractive-demo");
    set("input.value", `Answer from the context only.\n\nContext:\n${context}\n\nQuestion: ${question}`);
    const titles = new Set(hits.map((hit) => hit.passage.title));
    const sentences = context
      .split(/\n+|(?<=[.!?])\s+/)
      .map((sentence) => sentence.trim())
      .filter((sentence) => sentence.length > 20 && sentence !== "---" && !titles.has(sentence));
    const scored = sentences
      .map((sentence, index) => {
        const tokens = tokenize(sentence);
        let score = 0;
        for (const token of query) if (tokens.has(token)) score += idf.get(token) ?? 0;
        return { sentence, index, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, config.max_sentences)
      .sort((a, b) => a.index - b.index);
    const text = scored.length > 0 ? scored.map((item) => item.sentence).join(" ") : "I could not find that in the help center.";
    set("output.value", text);
    return { text, abstained: scored.length === 0 };
  });

  spans.unshift({
    traceId,
    spanId: rootId,
    name: "rag.query",
    startTimeUnixNano: String(rootStart),
    endTimeUnixNano: String(clock()),
    attributes: [attribute("openinference.span.kind", "CHAIN"), attribute("input.value", question), attribute("output.value", answer.text)],
    status: { code: 1 },
  });

  return {
    row: {
      question,
      answer: answer.text,
      retrieved_contexts: hits.map((hit) => hit.passage.text),
      ground_truth: groundTruth ?? null,
      abstained: answer.abstained,
    },
    trace: { resourceSpans: [{ resource: { attributes: [attribute("service.name", "nimbus-demo-rag")] }, scopeSpans: [{ scope: { name: "rag-doctor.demo" }, spans }] }] },
  };
}
