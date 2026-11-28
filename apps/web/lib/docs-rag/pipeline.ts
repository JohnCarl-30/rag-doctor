import corpus from "./corpus.json" with { type: "json" };

/**
 * A small but real RAG pipeline over part of the eve documentation: BM25 retrieval and
 * a Claude model writing the answer. It speaks the contract Rag Doctor's `run_pipeline`
 * tool expects, takes its settings from the request, and returns a trace of each step.
 * Without ANTHROPIC_API_KEY it falls back to quoting the best sentence, so it runs
 * (less convincingly) with no key.
 */
export interface DocsRagConfig {
  /** Passages handed to the model. */
  top_k: number;
  /** "article" indexes whole sections; "paragraph" indexes single paragraphs. */
  chunking: "article" | "paragraph";
  /** Count query terms that appear in the section heading twice. */
  title_boost: boolean;
  /** Cut the assembled context to this many characters. 0 means no limit. */
  context_char_limit: number;
  /** Longest answer the model may write, in sentences. */
  max_sentences: number;
}

export const DEFAULT_CONFIG: DocsRagConfig = { top_k: 4, chunking: "article", title_boost: true, context_char_limit: 0, max_sentences: 3 };

const STOP = new Set("the and for are but not you all can our how what when does with from this that have has was into your about a an to of in on is or it be as at by if do".split(" "));
const tokenize = (text: string): string[] => (text.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter((token) => token.length > 1 && !STOP.has(token));

interface Passage {
  id: string;
  heading: string;
  text: string;
  tokens: Map<string, number>;
  headingTokens: Set<string>;
  length: number;
}

function buildIndex(chunking: DocsRagConfig["chunking"]) {
  const passages: Passage[] = [];
  for (const page of corpus) {
    const sections = page.text.split(/\n(?=#{2,3} )/);
    sections.forEach((section, sectionIndex) => {
      const firstLine = section.split("\n", 1)[0]!;
      const heading = /^#{2,3} /.test(firstLine) ? `${page.title} > ${firstLine.replace(/^#+ /, "")}` : page.title;
      const parts = chunking === "article" ? [section] : section.split(/\n\n+/).filter((part) => part.trim().length > 60);
      parts.forEach((part, partIndex) => {
        const text = `${heading}\n\n${part.trim()}`;
        const tokens = new Map<string, number>();
        const list = tokenize(text);
        for (const token of list) tokens.set(token, (tokens.get(token) ?? 0) + 1);
        passages.push({ id: `${page.id}#${sectionIndex + 1}${chunking === "paragraph" ? `.${partIndex + 1}` : ""}`, heading, text, tokens, headingTokens: new Set(tokenize(heading)), length: list.length });
      });
    });
  }
  const documentFrequency = new Map<string, number>();
  for (const passage of passages) for (const token of passage.tokens.keys()) documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
  const averageLength = passages.reduce((sum, passage) => sum + passage.length, 0) / passages.length;
  return { passages, documentFrequency, averageLength };
}

const indexes = new Map<string, ReturnType<typeof buildIndex>>();
const indexFor = (chunking: DocsRagConfig["chunking"]) => indexes.get(chunking) ?? (indexes.set(chunking, buildIndex(chunking)), indexes.get(chunking)!);

type Attribute = { key: string; value: Record<string, unknown> };
const attribute = (key: string, value: string | number | boolean): Attribute => ({
  key,
  value: typeof value === "string" ? { stringValue: value } : typeof value === "boolean" ? { boolValue: value } : Number.isInteger(value) ? { intValue: value } : { doubleValue: value },
});
const randomHex = (bytes: number): string => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");

export function parseConfig(input: unknown): DocsRagConfig {
  const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const integer = (key: keyof DocsRagConfig, min: number, max: number): number => {
    const value = raw[key];
    return typeof value === "number" && Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : (DEFAULT_CONFIG[key] as number);
  };
  return {
    top_k: integer("top_k", 1, 10),
    chunking: raw.chunking === "paragraph" ? "paragraph" : raw.chunking === "article" ? "article" : DEFAULT_CONFIG.chunking,
    title_boost: typeof raw.title_boost === "boolean" ? raw.title_boost : DEFAULT_CONFIG.title_boost,
    context_char_limit: integer("context_char_limit", 0, 100_000),
    max_sentences: integer("max_sentences", 1, 6),
  };
}

export async function answer(question: string, config: DocsRagConfig) {
  const { passages, documentFrequency, averageLength } = indexFor(config.chunking);
  const traceId = randomHex(16);
  const rootId = randomHex(8);
  const spans: Record<string, unknown>[] = [];
  const now = () => `${Date.now()}000000`;
  const span = async <T>(name: string, kind: string, run: (set: (key: string, value: string | number | boolean) => void) => T | Promise<T>): Promise<T> => {
    const attributes = [attribute("openinference.span.kind", kind)];
    const start = now();
    let failure: unknown;
    try {
      return await run((key, value) => attributes.push(attribute(key, value)));
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      spans.push({ traceId, spanId: randomHex(8), parentSpanId: rootId, name, startTimeUnixNano: start, endTimeUnixNano: now(), attributes, status: failure ? { code: 2, message: String(failure).slice(0, 200) } : { code: 1 } });
    }
  };
  const rootStart = now();
  const query = [...new Set(tokenize(question))];

  const hits = await span("retrieve", "RETRIEVER", (set) => {
    set("input.value", question);
    set("retrieval.top_k", config.top_k);
    const ranked = passages
      .map((passage) => {
        let score = 0;
        for (const token of query) {
          let frequency = passage.tokens.get(token) ?? 0;
          if (frequency === 0) continue;
          if (config.title_boost && passage.headingTokens.has(token)) frequency *= 2;
          const idf = Math.log(1 + (passages.length - documentFrequency.get(token)! + 0.5) / (documentFrequency.get(token)! + 0.5));
          score += (idf * frequency * 2.5) / (frequency + 1.5 * (0.25 + (0.75 * passage.length) / averageLength));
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

  const context = await span("build_prompt", "CHAIN", (set) => {
    const joined = hits.map((hit) => hit.passage.text).join("\n\n---\n\n");
    const limited = config.context_char_limit > 0 ? joined.slice(0, config.context_char_limit) : joined;
    set("input.value", `${hits.length} documents, ${joined.length} chars`);
    set("output.value", `${limited.length} chars`);
    set("rag.context.truncated", limited.length < joined.length);
    return limited;
  });

  const generated = await span("generate", "LLM", async (set) => {
    const system = `You answer questions about the eve agent framework using only the context you are given. Answer in at most ${config.max_sentences} sentence${config.max_sentences === 1 ? "" : "s"}, quoting exact names and numbers. If the context does not contain the answer, reply exactly: I don't know.`;
    const prompt = `Context:\n${context}\n\nQuestion: ${question}`;
    set("input.value", `${system}\n\n${prompt}`);
    if (!process.env.ANTHROPIC_API_KEY) {
      set("llm.model_name", "extractive-fallback");
      const best = context
        .split(/\n+|(?<=[.!?])\s+/)
        .map((sentence) => ({ sentence: sentence.trim(), score: tokenize(sentence).filter((token) => query.includes(token)).length }))
        .filter((item) => item.sentence.length > 25 && item.score > 0)
        .sort((a, b) => b.score - a.score)[0];
      const text = best?.sentence ?? "I don't know.";
      set("output.value", text);
      return text;
    }
    const [{ generateText }, { anthropic }] = await Promise.all([import("ai"), import("eve/models/anthropic")]);
    const modelName = process.env.DOCS_RAG_MODEL ?? "claude-haiku-5-5";
    set("llm.model_name", modelName);
    const result = await generateText({ model: anthropic(modelName), system, prompt, maxOutputTokens: 1024 });
    // A model can spend its whole budget before writing anything. Treat that as declining to answer.
    const text = result.text.trim() || "I don't know.";
    set("output.value", text);
    if (result.usage.inputTokens != null) set("llm.token_count.prompt", result.usage.inputTokens);
    if (result.usage.outputTokens != null) set("llm.token_count.completion", result.usage.outputTokens);
    set("llm.finish_reason", String(result.finishReason));
    return text;
  });

  spans.unshift({ traceId, spanId: rootId, name: "docs_rag.query", startTimeUnixNano: rootStart, endTimeUnixNano: now(), attributes: [attribute("openinference.span.kind", "CHAIN"), attribute("input.value", question), attribute("output.value", generated)], status: { code: 1 } });

  return {
    answer: generated,
    retrieved_contexts: hits.map((hit) => hit.passage.text),
    abstained: /^i don'?t know\.?$/i.test(generated),
    config,
    trace: { resourceSpans: [{ resource: { attributes: [attribute("service.name", "eve-docs-rag")] }, scopeSpans: [{ scope: { name: "rag-doctor.example" }, spans }] }] },
  };
}
