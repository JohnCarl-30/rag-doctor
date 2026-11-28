import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compareRuns, pairRows, rowEvidence, triage, worstRowDrops } from "../agent/lib/compare.ts";
import { answerQuestion, DEFAULT_CONFIG } from "../agent/lib/demo-rag.ts";
import { scoresFromVerdict } from "../agent/lib/judge.ts";
import { scoreRowLexical } from "../agent/lib/lexical.ts";
import { assertAllowedUrl, demoRef, describeRef, goldenOf, newRunId, parseDemoRef, parseGolden, parseRunFile, pipelineOf, resolveRun, runDemo } from "../agent/lib/store.ts";
import { analyzeTrace, parseTrace } from "../agent/lib/trace.ts";

test("lexical scores reproduce the committed rag-eval-harness snapshot", async () => {
  for (const ref of ["sample:nimbus-baseline", "sample:nimbus-weak"]) {
    const run = await resolveRun(ref);
    for (const row of run.rows) {
      const rescored = scoreRowLexical(row).metrics;
      for (const [name, value] of Object.entries(row.metrics)) assert.equal(rescored[name], value, `${ref} ${name}: ${row.question}`);
    }
  }
});

test("the gate fails the weak sample on context recall only", async () => {
  const [baseline, head] = await Promise.all([resolveRun("sample:nimbus-baseline"), resolveRun("sample:nimbus-weak")]);
  const report = compareRuns(baseline, head);
  assert.equal(report.passed, false);
  assert.deepEqual(report.deltas.filter((item) => item.dropped).map((item) => item.metric), ["context_recall"]);
  const groups = triage(report, baseline.rows, head.rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.stage, "retrieval");
  const evidence = rowEvidence(groups[0]!.rows[0]!.index, ...(pairRows(baseline.rows, head.rows)[groups[0]!.rows[0]!.index] as [any, any]));
  assert.ok(evidence.lost_contexts.length > 0);
});

test("rows pair by question, not position", () => {
  const row = (question: string, recall: number) => ({ question, answer: "a", retrieved_contexts: [], ground_truth: "g", metrics: { context_recall: recall }, error: null });
  const drops = worstRowDrops([row("one", 1), row("two", 1)], [row("two", 0.2), row("one", 1)]);
  assert.deepEqual(drops.map((drop) => [drop.index, drop.question, drop.drop]), [[0, "two", 0.8]]);
});

test("more errored rows fail the gate even when means hold", () => {
  const run = (errors: number) => ({ run_id: "x", evaluator: "lexical", means: { faithfulness: 1 }, error_count: errors, rows: [] });
  assert.equal(compareRuns(run(0), run(2)).passed, false);
});

test("a drop of exactly the threshold passes", () => {
  const run = (recall: number) => ({ run_id: "x", evaluator: "lexical", means: { recall_at_k: recall }, error_count: 0, rows: [] });
  assert.equal(compareRuns(run(0.9), run(0.85), 0.05).passed, true);
  assert.equal(compareRuns(run(0.9), run(0.84), 0.05).passed, false);
});

test("demo references round-trip and reject bad settings", () => {
  const config = { ...DEFAULT_CONFIG, top_k: 1, chunking: "paragraph" as const };
  assert.deepEqual(parseDemoRef(demoRef(config)), config);
  assert.deepEqual(parseDemoRef("demo:top_k=2"), { ...DEFAULT_CONFIG, top_k: 2 });
  assert.throws(() => parseDemoRef("demo:top_k=many"));
  assert.throws(() => parseDemoRef("demo:chunking=sentence"));
});

test("the demo pipeline is deterministic", () => {
  const first = answerQuestion("Can event data cross Nimbus workspaces?", DEFAULT_CONFIG).row;
  const second = answerQuestion("Can event data cross Nimbus workspaces?", DEFAULT_CONFIG).row;
  assert.deepEqual(first, second);
  assert.equal(first.retrieved_contexts.length, 3);
});

test("trace verdict follows the expected fact through the pipeline", () => {
  const baseline = runDemo(DEFAULT_CONFIG);
  const verdict = (config: typeof DEFAULT_CONFIG, index: number) => {
    const row = baseline.rows[index]!;
    return analyzeTrace(parseTrace(answerQuestion(row.question, config, row.ground_truth).trace), { groundTruth: row.ground_truth }).verdict;
  };
  const healthy = baseline.rows.findIndex((_, index) => verdict(DEFAULT_CONFIG, index).stage === "none");
  assert.ok(healthy >= 0);
  // Cutting the context to a few characters removes the fact after retrieval found it.
  const cut = verdict({ ...DEFAULT_CONFIG, context_char_limit: 20 }, healthy);
  assert.equal(cut.stage, "context_assembly");
  assert.equal(cut.failing_step, "build_prompt");
});

test("trace parser reads flat OpenInference spans and flags errors and empty retrieval", () => {
  const report = analyzeTrace(
    parseTrace({
      spans: [
        { context: { trace_id: "t1", span_id: "a" }, name: "query", span_kind: "CHAIN", start_time: "2026-01-01T00:00:00.000Z", end_time: "2026-01-01T00:00:02.000Z", attributes: {} },
        { context: { trace_id: "t1", span_id: "b" }, parent_id: "a", name: "vector_search", start_time: "2026-01-01T00:00:00.100Z", end_time: "2026-01-01T00:00:00.300Z", attributes: { openinference: { span: { kind: "RETRIEVER" } } } },
        { context: { trace_id: "t1", span_id: "c" }, parent_id: "a", name: "chat", status_code: "ERROR", status_message: "rate limited", start_time: "2026-01-01T00:00:00.400Z", end_time: "2026-01-01T00:00:01.900Z", attributes: { "gen_ai.operation.name": "chat" } },
      ],
    }),
  );
  assert.equal(report.trace_id, "t1");
  assert.deepEqual(report.steps.map((step) => step.kind), ["CHAIN", "RETRIEVER", "LLM"]);
  assert.equal(report.steps[1]!.ms, 200);
  assert.equal(report.verdict.stage, "error");
  assert.equal(report.verdict.failing_step, "chat");
  assert.ok(report.findings.some((finding) => finding.message === "Retriever returned no documents."));
});

test("run files parse as snapshots, arrays, or JSONL", () => {
  const jsonl = '{"user_input":"q1","response":"a1","contexts":["c1"],"reference":"g1"}\n{"question":"q2","answer":"a2","retrieved_contexts":"[\\"c2\\"]"}\n';
  const parsed = parseRunFile(jsonl, "x");
  assert.equal(parsed.kind, "rows");
  assert.deepEqual(parsed.kind === "rows" && parsed.rows.map((row) => [row.question, row.answer, row.retrieved_contexts, row.ground_truth]), [["q1", "a1", ["c1"], "g1"], ["q2", "a2", ["c2"], null]]);
  const snapshot = parseRunFile(JSON.stringify({ evaluator: "ragas", rows: [{ question: "q", answer: "a", retrieved_contexts: [], metrics: { faithfulness: 0.5 } }] }), "y");
  assert.equal(snapshot.kind === "run" && snapshot.run.means.faithfulness, 0.5);
  assert.throws(() => parseRunFile("{\"means\":{}}", "z"));
});

test("URL fetches are limited to the allowlist", () => {
  assert.throws(() => assertAllowedUrl("https://example.com/run.json"), /not allowed/);
  assert.throws(() => assertAllowedUrl("http://raw.githubusercontent.com/x"), /https/);
  assert.equal(assertAllowedUrl("https://raw.githubusercontent.com/a/b/main/run.json").hostname, "raw.githubusercontent.com");
  assert.equal(assertAllowedUrl("http://localhost:8080/query").port, "8080");
});

test("judge verdicts turn into Ragas-style scores", () => {
  const metrics = scoresFromVerdict(
    {
      answer_claims: [{ claim: "a", supported_by_context: true }, { claim: "b", supported_by_context: false }],
      ground_truth_statements: [{ statement: "s", found_in_context: true }],
      context_relevant: [false, true, true],
      answer_relevancy: 0.5,
    },
    { question: "q", answer: "a", ground_truth: "g", retrieved_contexts: ["1", "2", "3"] },
  );
  // Relevant contexts sit at ranks 2 and 3: (1/2 + 2/3) / 2.
  assert.deepEqual(metrics, { faithfulness: 0.5, answer_relevancy: 0.5, context_recall: 1, context_precision: 0.5833 });
});

test("runs are attributed to the pipeline that produced them", () => {
  assert.notEqual(pipelineOf("sample:nimbus-baseline"), pipelineOf("demo:top_k=1"));
  assert.equal(pipelineOf("judge:demo:top_k=1"), pipelineOf("demo:top_k=3"));
  assert.equal(pipelineOf("https://raw.githubusercontent.com/a/b/main/run.json"), "external");
  assert.equal(pipelineOf("run:abc1"), "external");
});

const example = (path: string) => readFileSync(new URL(`../examples/${path}`, import.meta.url), "utf8");

test("committed example traces give the documented verdicts", () => {
  for (const [file, stage] of [["healthy", "none"], ["retrieval-miss", "retrieval"], ["context-cut", "context_assembly"]] as const) {
    const payload = JSON.parse(example(`traces/${file}.json`));
    const report = analyzeTrace(parseTrace(payload), { groundTruth: payload.ground_truth });
    assert.equal(report.verdict.stage, stage, file);
    assert.equal(report.steps.length, 4, file);
  }
});

test("golden sets parse from CSV, JSON and JSONL", () => {
  const csv = parseGolden(example("golden.csv"));
  assert.equal(csv.length, 5);
  assert.deepEqual(csv[3], { question: "What is the CSV export row cap?", ground_truth: "CSV exports are capped at 500,000 rows per file." });
  assert.deepEqual(parseGolden('question,reference\r\n"He said ""hi"", twice",\r\nplain,answer\r\n'), [
    { question: 'He said "hi", twice', ground_truth: null },
    { question: "plain", ground_truth: "answer" },
  ]);
  assert.deepEqual(parseGolden('[{"user_input":"q","reference":"g"}]'), [{ question: "q", ground_truth: "g" }]);
  assert.deepEqual(parseGolden('{"question":"a"}\n{"question":"b","ground_truth":"c"}'), [{ question: "a", ground_truth: null }, { question: "b", ground_truth: "c" }]);
  assert.throws(() => parseGolden("answer\nfoo"), /no rows/);
});

test("a demo run on a custom golden set keeps its own identity", () => {
  const source = "https://raw.githubusercontent.com/a/b/main/golden.csv";
  const rows = parseGolden(example("golden.csv"));
  const run = runDemo(DEFAULT_CONFIG, { source, rows });
  assert.equal(run.rows.length, 5);
  assert.equal(goldenOf(run.run_id), source);
  assert.deepEqual(parseDemoRef(run.run_id), DEFAULT_CONFIG);
  assert.notEqual(pipelineOf(run.run_id), pipelineOf(demoRef(DEFAULT_CONFIG)));
  assert.equal(goldenOf(demoRef(DEFAULT_CONFIG)), null);
});

test("activity labels name a run by what differs from the defaults", () => {
  assert.equal(describeRef(demoRef(DEFAULT_CONFIG)), "demo (defaults)");
  assert.equal(describeRef(demoRef({ ...DEFAULT_CONFIG, top_k: 1, chunking: "paragraph" })), "demo (top_k=1, chunking=paragraph)");
  assert.equal(describeRef("judge:demo:top_k=2"), "demo (top_k=2), judged");
  assert.equal(describeRef("sample:nimbus-weak"), "sample:nimbus-weak");
  assert.equal(describeRef("https://raw.githubusercontent.com/a/b/main/run.jsonl"), "run.jsonl");
  assert.equal(describeRef("demo:top_k=many"), "demo run");
  assert.equal(describeRef("run:unknown"), "run:unknown");
});

test("endpoint runs are kept, found again and named by their settings", async () => {
  const { storeRun, storedRun, storedTrace } = await import("../agent/lib/run-state.ts");
  const id = newRunId({ top_k: 1, chunking: "paragraph" });
  assert.match(id, /^run:top_k=1,chunking=paragraph~\w+$/);
  assert.equal(describeRef(id), "pipeline run (top_k=1, chunking=paragraph)");
  assert.equal(describeRef(newRunId()), "pipeline run (defaults)");
  assert.equal(describeRef(`judge:${id}`), "pipeline run (top_k=1, chunking=paragraph), judged");
  const run = { run_id: "run:test1", evaluator: "lexical", means: { mrr: 1 }, error_count: 0, rows: [], config: { top_k: 1, endpoint: "https://example.test/rag", traces: 1 } };
  // Outside an eve session the run is only kept in this process.
  assert.equal(storeRun(run, [{ verdict: { stage: "retrieval" } }]), "process");
  assert.equal(storedRun("run:test1")?.means.mrr, 1);
  assert.deepEqual(storedTrace("run:test1", 0), { verdict: { stage: "retrieval" } });
  assert.equal(storedTrace("run:test1", 5), null);
  assert.equal((await resolveRun("run:test1")).run_id, "run:test1");
  assert.match(pipelineOf("run:test1"), /example\.test\/rag/);
  await assert.rejects(resolveRun("run:missing"), /not found/);
});

test("the example docs pipeline answers its golden set and returns readable traces", async () => {
  const { answer, DEFAULT_CONFIG: defaults, parseConfig } = await import("../apps/web/lib/docs-rag/pipeline.ts");
  const golden = parseGolden(example("docs-rag/golden.csv"));
  assert.equal(golden.length, 18);
  const recall = async (config: typeof defaults) => {
    let hits = 0;
    for (const item of golden) {
      const result = await answer(item.question, config);
      const row = scoreRowLexical({ question: item.question, answer: result.answer, retrieved_contexts: result.retrieved_contexts, ground_truth: item.ground_truth });
      hits += row.metrics.recall_at_k ?? 0;
      assert.equal(analyzeTrace(parseTrace(result.trace), { groundTruth: item.ground_truth }).steps.length, 4);
    }
    return hits / golden.length;
  };
  // Every expected answer is retrievable with the defaults; a narrower retriever loses some.
  assert.equal(await recall(defaults), 1);
  assert.ok((await recall({ ...defaults, chunking: "paragraph", top_k: 1 })) < 0.7);
  assert.deepEqual(parseConfig({ top_k: 99, chunking: "nope", max_sentences: "2" }), { ...defaults, top_k: 10 });
});
