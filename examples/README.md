# Examples

Files to try Rag Doctor's own-data paths with. Once the repository is public, each is reachable at
`https://raw.githubusercontent.com/JohnCarl-30/rag-doctor/main/examples/<path>`, a host the tools allow by default.

## Traces

OTLP JSON with OpenInference attributes, recorded from the demo pipeline. Each file also carries the expected answer in a top-level `ground_truth` field, which `inspect_trace` ignores; pass it yourself.

| File | Setting that produced it | Verdict |
| --- | --- | --- |
| `traces/healthy.json` | defaults | `none` |
| `traces/retrieval-miss.json` | `chunking=paragraph`, `top_k=1` | `retrieval` |
| `traces/context-cut.json` | `context_char_limit=60` | `context_assembly` |

Ask the agent:

> Inspect the trace at https://raw.githubusercontent.com/JohnCarl-30/rag-doctor/main/examples/traces/context-cut.json. The expected answer is "Event data never crosses workspaces."

Regenerate them with `npm run examples`.

## Golden set

`golden.csv` is a five-question golden set in the format `run_pipeline` accepts through its `golden` input: a header row with `question` and `ground_truth`. JSON arrays and JSONL with the same field names also work.

> Run the demo pipeline on the golden set at https://raw.githubusercontent.com/JohnCarl-30/rag-doctor/main/examples/golden.csv with the defaults and with top_k=1, and compare them.

## A live pipeline: the eve docs assistant

`docs-rag/golden.csv` is the golden set for a small but real RAG pipeline that ships with the web app: BM25 retrieval over part of the eve documentation, and a Claude model writing the answer. Its code is in [`apps/web/lib/docs-rag`](../apps/web/lib/docs-rag) and it is served at `/api/docs-rag`.

It shows the full own-pipeline path: Rag Doctor calls the endpoint for every golden question, sends the settings it wants to test as `config`, scores the answers, and reads the trace the endpoint returns for each one.

Run the web app (`npm run dev:web`) and ask:

> Our docs assistant at http://localhost:3000/api/docs-rag got worse after a deploy. The deploy set top_k=1 and chunking=paragraph; before that it ran with top_k=4 and chunking=article. Use the golden set at https://raw.githubusercontent.com/JohnCarl-30/rag-doctor/main/examples/docs-rag/golden.csv. Find the cause and test a fix.

Each run makes 18 model calls on your Anthropic key (`claude-haiku-5-5` by default; set `DOCS_RAG_MODEL` to change it). Without a key the pipeline quotes the best-matching sentence instead of calling a model. On a deployment, set `RAG_DOCTOR_SUT_TOKEN`: the endpoint then requires it as a bearer token, and the agent sends it.

The corpus is twelve pages of the [eve documentation](https://eve.dev/docs), copied from the installed `eve` package (Apache-2.0) by `npm run corpus`.
