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
