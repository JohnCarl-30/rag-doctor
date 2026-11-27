// Regenerates examples/traces/*.json from the demo pipeline: `npm run examples`.
import { mkdirSync, writeFileSync } from "node:fs";
import { answerQuestion, DEFAULT_CONFIG, type DemoConfig } from "../agent/lib/demo-rag.ts";
import { goldenSet } from "../agent/lib/store.ts";
import { analyzeTrace, parseTrace } from "../agent/lib/trace.ts";

const golden = goldenSet();
const cases: { file: string; question: string; config: DemoConfig; expect: string }[] = [
  { file: "healthy", question: "Can event data cross Nimbus workspaces?", config: DEFAULT_CONFIG, expect: "none" },
  { file: "retrieval-miss", question: "Which plans include SSO?", config: { ...DEFAULT_CONFIG, chunking: "paragraph", top_k: 1 }, expect: "retrieval" },
  { file: "context-cut", question: "Can event data cross Nimbus workspaces?", config: { ...DEFAULT_CONFIG, context_char_limit: 60 }, expect: "context_assembly" },
];

mkdirSync(new URL("../examples/traces/", import.meta.url), { recursive: true });
for (const item of cases) {
  const truth = golden.find((row) => row.question === item.question)?.ground_truth;
  if (!truth) throw new Error(`No ground truth for: ${item.question}`);
  const { trace } = answerQuestion(item.question, item.config, truth);
  const verdict = analyzeTrace(parseTrace(trace), { groundTruth: truth }).verdict.stage;
  if (verdict !== item.expect) throw new Error(`${item.file}: expected ${item.expect}, got ${verdict}`);
  writeFileSync(new URL(`../examples/traces/${item.file}.json`, import.meta.url), `${JSON.stringify({ ground_truth: truth, ...trace }, null, 2)}\n`);
  console.log(`${item.file}.json  verdict=${verdict}  ground_truth="${truth}"`);
}
