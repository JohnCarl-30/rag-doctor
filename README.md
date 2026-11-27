# Rag Doctor

**Your RAG got worse. Rag Doctor finds out why, shows the step that broke, and tests the fix.**

Rag Doctor is an agent built with [eve](https://eve.dev). Give it a baseline run and a worse run of a retrieval-augmented generation (RAG) pipeline and it works the problem the way an engineer would:

1. **Gate.** Compares the two runs metric by metric and sorts each failing metric into a pipeline stage (retrieval or generation).
2. **Evidence.** Reads the questions that dropped most: expected answer, both answers, and the contexts the new run lost or gained.
3. **Trace.** Opens the trace of those questions and follows the expected fact through the pipeline to name the step that lost it: never retrieved, retrieved but cut before the model, or seen by the model and not stated.
4. **Fix.** Changes one setting, reruns the pipeline, and compares again. A fix counts only when the rerun passes the gate.

Metrics follow the [Ragas](https://docs.ragas.io) definitions: faithfulness, answer relevancy, context precision and context recall, plus recall@k and MRR.

## Try it

Requires Node.js 24 or newer and an Anthropic API key. Put it in `.env.local` as `ANTHROPIC_API_KEY=...`. To use another provider, change the model in [`agent/agent.ts`](agent/agent.ts).

```bash
npm install
```

```bash
npx eve dev
```

Then ask:

> Our demo pipeline got worse after a deploy. The new settings are chunking=paragraph and top_k=1; before it ran on the defaults. Find the cause and test a fix.

The repository ships a small keyless RAG pipeline over ten help-center articles for a fictional product, Nimbus, with 40 golden questions. Scoring that pipeline needs no key, so the only model calls are the agent's own.

On that prompt the tools return these numbers (lexical evaluator, deterministic):

| Metric | Defaults | paragraph, top_k=1 | Delta |
| --- | --- | --- | --- |
| recall_at_k | 0.900 | 0.700 | -0.200 |
| mrr | 0.875 | 0.700 | -0.175 |
| context_recall | 0.895 | 0.759 | -0.136 |
| answer_relevancy | 0.686 | 0.620 | -0.065 |

Raising `top_k` back to 3 while keeping paragraph chunks still fails the gate (recall_at_k 0.825, MRR 0.746). Reverting to article chunks passes, even at `top_k=1`. The agent has to find that by rerunning, not by guessing.

Those numbers are from the lexical evaluator. In one run with the `judge` evaluator, article chunks at `top_k=1` narrowly failed instead (context_recall 0.875 to 0.819, against a 0.05 threshold), and only restoring both settings passed. Judge scores vary between runs, so treat a miss that small as a tie.

Other prompts:

- `Why did sample:nimbus-weak get worse than sample:nimbus-baseline?` uses two frozen snapshots from [rag-eval-harness](https://github.com/JohnCarl-30/rag-eval-harness).
- `Someone set context_char_limit to 250. What did it break?` produces a failure after retrieval, in prompt assembly.
- `Score https://raw.githubusercontent.com/<you>/<repo>/main/run.jsonl and show the worst rows.`

## Use it from Slack

The agent answers `@mentions` and DMs, replies in a thread, and keeps one session per thread, so a follow-up such as "now try top_k=3" continues the same investigation. While it works, the thread status shows the tool it is running.

The channel in [`agent/channels/slack.ts`](agent/channels/slack.ts) reads two environment variables. Slack needs a public URL, so deploy first (`npx eve deploy`, or any host).

1. Create an app at [api.slack.com/apps](https://api.slack.com/apps).
2. Add the bot scopes `app_mentions:read` and `chat:write`. For DMs add `im:history`; for long replies add `files:write`.
3. Install the app to your workspace.
4. Set `SLACK_BOT_TOKEN` (the Bot User OAuth Token) and `SLACK_SIGNING_SECRET` (under **Basic Information**) in your host's environment and in `.env.local`.
5. Under **Event Subscriptions** and **Interactivity & Shortcuts**, set the Request URL to `https://<your-agent>/eve/v1/slack`. Subscribe to `app_mention`, and to `message.im` for DMs.
6. Invite the bot to a channel and mention it:

> @Rag Doctor why did sample:nimbus-weak get worse than sample:nimbus-baseline?

On Vercel you can let Vercel Connect manage the Slack app and tokens instead: run `npx eve add channel/slack` and choose **Set up Vercel Connect**. See the [eve Slack docs](https://eve.dev/docs/channels/slack).

## Tools

| Tool | What it does |
| --- | --- |
| `run_pipeline` | Runs the golden set through the demo pipeline, or through your own HTTP endpoint, and scores it. |
| `evaluate_run` | Loads a run by reference or URL, scores unscored rows, lists the lowest rows. |
| `compare_runs` | The regression gate: per-metric deltas, pass or fail, failing stages with their worst rows. |
| `row_detail` | One question side by side in two runs, with lost and gained contexts. |
| `inspect_trace` | Reads a trace and returns the failing step with a reason. |

The procedure the agent follows lives in a skill, [`agent/skills/diagnose-regression.md`](agent/skills/diagnose-regression.md), which eve loads on demand.

## Use your own pipeline

**Runs.** `evaluate_run` accepts an https URL to a rag-eval snapshot, a JSON array, or JSONL with `question`, `answer`, `retrieved_contexts` and optional `ground_truth` per row (the Ragas names `user_input`, `response`, `contexts` and `reference` also work).

**Live endpoint.** `run_pipeline` with `url` POSTs `{"question": "...", "config": {...}}` for each golden question and expects `{"answer": "...", "retrieved_contexts": ["..."]}`. The settings the agent wants to test arrive in `config`.

**Golden set.** `run_pipeline` with `golden` takes an https URL to your own questions: a JSON array, JSONL, or CSV with `question` and `ground_truth` columns, up to 200 rows. Without it, the 40 bundled Nimbus questions are used. Runs on different golden sets are not comparable, and `compare_runs` refuses to compare them.

**Traces.** `inspect_trace` with `source` reads OTLP JSON (`resourceSpans`) or a list of spans that use [OpenInference](https://github.com/Arize-ai/openinference) attributes (`openinference.span.kind`, `retrieval.documents.N.document.content`, `input.value`, `output.value`) or the `gen_ai.*` conventions. Pass `ground_truth` to get a verdict.

The [`examples/`](examples/) folder has a golden set and three recorded traces to try these paths with.

Tools only fetch from hosts on an allowlist:

| Variable | Default | Purpose |
| --- | --- | --- |
| `RAG_DOCTOR_ALLOWED_HOSTS` | `localhost,127.0.0.1,raw.githubusercontent.com,gist.githubusercontent.com` | Comma-separated hosts the tools may fetch. `*` allows any. |
| `RAG_DOCTOR_SUT_TOKEN` | unset | Sent as a bearer token to your pipeline endpoint. |
| `ANTHROPIC_API_KEY` | required | Used by the agent and by the `judge` evaluator. |
| `RAG_DOCTOR_JUDGE_MODEL` | eve's Anthropic default | Model for the `judge` evaluator: a bare Anthropic model id, or `provider/model` to route through Vercel AI Gateway. |

## Evaluators

- **lexical** (default): token overlap. Free, instant and deterministic, but blind to paraphrase. It is a port of the `lexical` evaluator in rag-eval-harness, and a test checks that it reproduces that project's committed scores exactly.
- **judge**: one structured LLM call per row, on the same Anthropic key as the agent. The judge and the agent are then the same model family, which is a weaker independent check than a second vendor; set `RAG_DOCTOR_JUDGE_MODEL` to change it. Faithfulness, context recall and context precision follow the Ragas formulas. Answer relevancy uses a rubric where Ragas uses embeddings, so that one number is not comparable with Ragas output.

## Develop

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run eval
```

`npm test` runs the unit tests for scoring, comparison, trace analysis and parsing; they need no key. `npm run eval` runs three eve evals in `evals/` against a real model.

## Limits

- Runs created from an HTTP endpoint (`run:<id>`) live in process memory. Sample and demo runs are recomputed from their reference, so they survive restarts.
- The trace verdict looks for the sentence that carries the expected fact, word for word, in the model input. A pipeline that rewrites or summarises its context before the model call will be reported as `context_assembly` even when the fact survived.
- Only demo runs keep traces. For your own pipeline, export the trace from your tracing backend.
- The demo generator is extractive, so its faithfulness is always near 1. Use it to study retrieval and context assembly, not hallucination.

## Credits

The Nimbus articles, golden questions and the two sample snapshots come from [rag-eval-harness](https://github.com/JohnCarl-30/rag-eval-harness) (MIT).

## License

MIT
