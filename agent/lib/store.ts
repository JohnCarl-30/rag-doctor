import baselineSample from "./data/baseline.json" with { type: "json" };
import weakSample from "./data/weak.json" with { type: "json" };
import { answerQuestion, DEFAULT_CONFIG, type DemoConfig } from "./demo-rag.ts";
import { buildRun, scoreRowLexical } from "./lexical.ts";
import { storedRun } from "./run-state.ts";
import type { EvalRow, RowScore, Run } from "./types.ts";

/**
 * Runs are addressed by a reference string the model can pass between tools:
 *   sample:nimbus-baseline | sample:nimbus-weak   bundled snapshots from rag-eval-harness
 *   demo:top_k=1&title_boost=false                the demo pipeline with these settings
 *   https://...                                   a run snapshot or trace rows to fetch
 *   run:<id>                                      a run created earlier in this process
 *   judge:<ref>                                   <ref> re-scored by the LLM judge
 * Sample and demo references are recomputed on demand, so they survive a restart.
 */
const SAMPLES: Record<string, Run> = {
  "nimbus-baseline": baselineSample as unknown as Run,
  "nimbus-weak": weakSample as unknown as Run,
};

export const SAMPLE_REFS = Object.keys(SAMPLES).map((name) => `sample:${name}`);

const cache = new Map<string, Run>();
let counter = 0;

/**
 * An endpoint run's reference spells out the settings it was made with, such as
 * `run:top_k=1,chunking=paragraph~mx0k1`, so a label can name the run without looking it up.
 */
export function newRunId(settings: Record<string, unknown> = {}): string {
  counter += 1;
  const described = Object.entries(settings).map(([key, value]) => `${key}=${String(value).replace(/[^\w.-]/g, "")}`).join(",") || "defaults";
  return `run:${described}~${Date.now().toString(36).slice(-4)}${counter}`;
}

export interface GoldenRow {
  question: string;
  ground_truth: string | null;
}

/** The 40 Nimbus questions with their expected answers. */
export function goldenSet(): GoldenRow[] {
  return SAMPLES["nimbus-baseline"]!.rows.map((row) => ({ question: row.question, ground_truth: row.ground_truth }));
}

export const GOLDEN_ROW_CAP = 200;

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') (field += '"'), (i += 1);
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") (row.push(field), (field = ""));
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  row.push(field);
  if (row.some((cell) => cell.trim())) rows.push(row);
  return rows;
}

/**
 * A golden set: questions with the answers you expect. Accepts a JSON array, an object
 * with `rows`, JSONL, or CSV with a header row. Columns: `question` (or `user_input`)
 * and `ground_truth` (or `reference`).
 */
export function parseGolden(text: string): GoldenRow[] {
  const trimmed = text.trim();
  let items: Record<string, unknown>[];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const parsed = parseRunFile(trimmed, "golden");
    items = parsed.kind === "run" ? parsed.run.rows.map((row) => ({ ...row })) : parsed.rows.map((row) => ({ ...row }));
  } else {
    const [header, ...lines] = parseCsv(trimmed);
    const names = (header ?? []).map((name) => name.trim().toLowerCase());
    items = lines.map((cells) => Object.fromEntries(names.map((name, index) => [name, cells[index] ?? ""])));
  }
  const rows = items
    .map((item) => {
      const truth = item.ground_truth ?? item.reference;
      return { question: String(item.question ?? item.user_input ?? "").trim(), ground_truth: truth == null || !String(truth).trim() ? null : String(truth).trim() };
    })
    .filter((row) => row.question);
  if (rows.length === 0) throw new Error("The golden set has no rows with a `question`.");
  if (rows.length > GOLDEN_ROW_CAP) throw new Error(`The golden set has ${rows.length} questions; the limit is ${GOLDEN_ROW_CAP}.`);
  return rows;
}

const goldenCache = new Map<string, GoldenRow[]>();

/** The bundled Nimbus questions, or the golden set at an https URL. */
export async function loadGolden(source?: string | null, signal?: AbortSignal): Promise<GoldenRow[]> {
  if (!source) return goldenSet();
  const cached = goldenCache.get(source);
  if (cached) return cached;
  const rows = parseGolden(await fetchText(source, signal));
  goldenCache.set(source, rows);
  return rows;
}

export function demoRef(config: DemoConfig, golden?: string | null): string {
  const params = new URLSearchParams();
  for (const key of Object.keys(DEFAULT_CONFIG).sort() as (keyof DemoConfig)[]) {
    params.set(key, String(config[key]));
  }
  if (golden) params.set("golden", golden);
  return `demo:${params.toString()}`;
}

/** The golden-set URL a demo reference was run on, or null for the bundled set. */
export function goldenOf(ref: string): string | null {
  const key = ref.trim().replace(/^judge:/, "");
  return key.startsWith("demo:") ? new URLSearchParams(key.slice("demo:".length)).get("golden") : null;
}

export function parseDemoRef(ref: string): DemoConfig {
  const params = new URLSearchParams(ref.slice("demo:".length));
  const config: DemoConfig = { ...DEFAULT_CONFIG };
  const number = (key: string, fallback: number) => {
    const value = params.get(key);
    if (value === null) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`demo reference: ${key} must be a non-negative integer`);
    return parsed;
  };
  config.top_k = Math.max(1, number("top_k", config.top_k));
  config.context_char_limit = number("context_char_limit", config.context_char_limit);
  config.max_sentences = Math.max(1, number("max_sentences", config.max_sentences));
  if (params.has("title_boost")) config.title_boost = params.get("title_boost") === "true";
  const chunking = params.get("chunking");
  if (chunking === "article" || chunking === "paragraph") config.chunking = chunking;
  else if (chunking !== null) throw new Error("demo reference: chunking must be article or paragraph");
  return config;
}

export function runDemo(config: DemoConfig, golden?: { source: string; rows: GoldenRow[] }): Run {
  const ref = demoRef(config, golden?.source);
  const cached = cache.get(ref);
  if (cached) return cached;
  const rows = (golden?.rows ?? goldenSet()).map((item) => scoreRowLexical(answerQuestion(item.question, config, item.ground_truth).row));
  const run = buildRun(rows, { run_id: ref, evaluator: "lexical", label: "nimbus-demo", config: { ...config, ...(golden ? { golden: golden.source } : {}) } });
  cache.set(ref, run);
  return run;
}

const DEFAULT_HOSTS = "localhost,127.0.0.1,raw.githubusercontent.com,gist.githubusercontent.com";

/** Tools fetch URLs the model supplies, so only hosts on the allowlist are reachable. */
export function assertAllowedUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Not a URL: ${value}`);
  }
  const allowed = (process.env.RAG_DOCTOR_ALLOWED_HOSTS ?? DEFAULT_HOSTS).split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  // A deployment may always call its own address, where the example pipeline lives.
  for (const own of [process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_URL]) if (own) allowed.push(own.toLowerCase());
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("Only https URLs are supported (http is allowed for localhost).");
  if (!allowed.includes("*") && !allowed.includes(url.hostname.toLowerCase())) {
    throw new Error(`Host ${url.hostname} is not allowed. Add it to RAG_DOCTOR_ALLOWED_HOSTS (comma-separated) to permit it.`);
  }
  return url;
}

const MAX_BYTES = 5_000_000;

export async function fetchText(value: string, signal?: AbortSignal): Promise<string> {
  const url = assertAllowedUrl(value);
  const response = await fetch(url, { signal: signal ?? AbortSignal.timeout(30_000), redirect: "error" });
  if (!response.ok) throw new Error(`GET ${url.hostname}${url.pathname} returned HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error(`File is larger than ${MAX_BYTES / 1e6} MB`);
  return text;
}

const pick = (item: Record<string, unknown>, ...names: string[]): unknown => {
  for (const name of names) if (item[name] != null) return item[name];
  return undefined;
};

function toContexts(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      /* a single plain-text context */
    }
    return [value];
  }
  return [];
}

export function toEvalRow(item: Record<string, unknown>): EvalRow {
  const answer = pick(item, "answer", "response");
  const truth = pick(item, "ground_truth", "reference");
  const abstained = pick(item, "abstained", "escalated");
  return {
    question: String(pick(item, "question", "user_input") ?? ""),
    answer: answer == null ? null : String(answer),
    retrieved_contexts: toContexts(pick(item, "retrieved_contexts", "contexts")),
    ground_truth: truth == null ? null : String(truth),
    error: item.error == null ? null : String(item.error),
    abstained: abstained === true || /^(1|true|yes|y)$/i.test(String(abstained ?? "")),
    reference_contexts: toContexts(pick(item, "reference_contexts", "relevant_contexts")),
  };
}

export type ParsedFile = { kind: "run"; run: Run } | { kind: "rows"; rows: EvalRow[] };

/** A scored snapshot (JSON object with `rows[].metrics`), a JSON array of rows, or JSONL. */
export function parseRunFile(text: string, ref: string): ParsedFile {
  const trimmed = text.trim();
  let items: unknown[];
  if (trimmed.startsWith("{") && !trimmed.includes("\n{")) {
    const payload = JSON.parse(trimmed) as Record<string, unknown>;
    const rows = payload.rows;
    if (!Array.isArray(rows)) throw new Error("JSON object has no `rows` array");
    if (rows.some((row) => row?.metrics && Object.keys(row.metrics).length > 0)) {
      const scored: RowScore[] = rows.map((row) => ({
        question: String(row.question ?? ""),
        answer: row.answer ?? null,
        retrieved_contexts: toContexts(row.retrieved_contexts),
        ground_truth: row.ground_truth ?? null,
        metrics: Object.fromEntries(Object.entries(row.metrics ?? {}).map(([key, value]) => [key, Number(value)])),
        error: row.error ?? null,
      }));
      const run = buildRun(scored, { run_id: ref, evaluator: String(payload.evaluator ?? "unknown"), label: (payload.label as string) ?? null });
      return { kind: "run", run };
    }
    items = rows;
  } else if (trimmed.startsWith("[")) {
    items = JSON.parse(trimmed) as unknown[];
  } else {
    items = trimmed.split("\n").filter((line) => line.trim()).map((line, index) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error(`Line ${index + 1} is not valid JSON`);
      }
    });
  }
  const rows = items.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null).map(toEvalRow);
  if (rows.length === 0) throw new Error("No rows found");
  return { kind: "rows", rows };
}

/** Rows of a reference as pipeline output, without scores. */
export function rowsOf(run: Run): EvalRow[] {
  return run.rows.map((row) => ({ ...row }));
}

export async function resolveRun(ref: string, signal?: AbortSignal): Promise<Run> {
  const key = ref.trim();
  const cached = cache.get(key);
  if (cached) return cached;
  if (key.startsWith("sample:")) {
    const sample = SAMPLES[key.slice("sample:".length)];
    if (!sample) throw new Error(`Unknown sample. Available: ${SAMPLE_REFS.join(", ")}`);
    const run = { ...sample, run_id: key };
    cache.set(key, run);
    return run;
  }
  if (key.startsWith("demo:")) {
    const source = goldenOf(key);
    return runDemo(parseDemoRef(key), source ? { source, rows: await loadGolden(source, signal) } : undefined);
  }
  if (key.startsWith("judge:")) {
    const { scoreRowsWithJudge } = await import("./judge.ts");
    const inner = await resolveRun(key.slice("judge:".length), signal);
    const run = buildRun(await scoreRowsWithJudge(rowsOf(inner), signal), { run_id: key, evaluator: "judge", label: inner.label, config: inner.config });
    cache.set(key, run);
    return run;
  }
  if (/^https?:\/\//.test(key)) {
    const parsed = parseRunFile(await fetchText(key, signal), key);
    const run = parsed.kind === "run" ? parsed.run : buildRun(parsed.rows.map(scoreRowLexical), { run_id: key, evaluator: "lexical" });
    cache.set(key, run);
    return run;
  }
  if (key.startsWith("run:")) {
    const stored = storedRun(key);
    if (stored) return stored;
    throw new Error(`${key} was not found in this conversation. Run the pipeline again.`);
  }
  throw new Error(`Unknown run reference "${ref}". Use sample:<name>, demo:<settings>, run:<id>, judge:<ref>, or an https URL.`);
}

/** Which pipeline produced a run. Scores from different pipelines are not comparable. */
export function pipelineOf(ref: string): string {
  const key = ref.trim().replace(/^judge:/, "");
  if (key.startsWith("sample:")) return "the frozen rag-eval-harness snapshots (sample:*)";
  if (key.startsWith("demo:")) {
    const golden = goldenOf(key);
    return golden ? `the demo pipeline on the golden set at ${golden}` : "the demo pipeline (demo:*)";
  }
  if (key.startsWith("run:")) {
    const config = storedRun(key)?.config;
    if (config?.endpoint) return `the pipeline at ${config.endpoint} on ${config.golden ? `the golden set at ${config.golden}` : "the bundled golden set"}`;
  }
  return "external";
}

/** Host and path of a URL, for activity labels. */
export function shortUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.host}${url.pathname}`;
  } catch {
    return value;
  }
}

/** A short name for a run reference, for activity labels: only the demo settings that differ from the defaults. */
export function describeRef(ref: string): string {
  const key = ref.trim();
  const judged = key.startsWith("judge:");
  const base = judged ? key.slice("judge:".length) : key;
  let name = base;
  if (base.startsWith("demo:")) {
    try {
      const config = parseDemoRef(base);
      const changed = (Object.keys(DEFAULT_CONFIG) as (keyof DemoConfig)[])
        .filter((setting) => config[setting] !== DEFAULT_CONFIG[setting])
        .map((setting) => `${setting}=${config[setting]}`);
      name = `demo (${changed.join(", ") || "defaults"}${goldenOf(base) ? ", own golden set" : ""})`;
    } catch {
      name = "demo run";
    }
  } else if (base.startsWith("run:")) {
    const settings = /^run:(.+)~\w+$/.exec(base)?.[1];
    if (settings) name = `pipeline run (${settings.replace(/,/g, ", ")})`;
  } else if (/^https?:\/\//.test(base)) {
    name = base.split("/").pop() || base;
  }
  return judged ? `${name}, judged` : name;
}

export function summarize(run: Run) {
  return { run: run.run_id, evaluator: run.evaluator, rows: run.rows.length, errors: run.error_count, means: run.means, ...(run.config ? { config: run.config } : {}) };
}
