---
description: Use when asked why a RAG pipeline's quality dropped, to compare two runs, to debug a bad answer or trace, or to find and test a fix.
---

# Diagnose a RAG regression

Work through these steps in order. Stop early only when the gate passes at step 1.

## 1. Establish the gate

Call `compare_runs` with the baseline and the head.

- Demo pipeline: create **both** runs with `run_pipeline`. The baseline uses the settings from before the change; when the user says "the defaults", call it with no settings. Never use a `sample:*` snapshot as the baseline for a demo run: it is a different pipeline.
- The user's own pipeline behind an HTTP endpoint: create both runs with `run_pipeline` and its `url`, passing the settings from before the change for the baseline and the changed settings for the head. Use the same `golden` URL for every run. Test fixes the same way, one setting at a time.
- Run files or snapshots the user gives you: compare those, or ask for the baseline.

- `passed: true`: report the table and stop. Nothing regressed.
- Otherwise note which **stage** each failing metric belongs to. That decides where to look.

## 2. Read the evidence rows

For each failing stage take the two or three rows `compare_runs` lists and call `row_detail` on each.

| What you see | It points to |
| --- | --- |
| `lost_contexts` holds the passage with the expected answer | Retrieval: the head stopped returning it |
| Same contexts, different answer | Generation or prompt assembly |
| Head has far fewer contexts | `top_k` or a filter changed |
| Contexts are fragments of the baseline's | Chunking changed |

## 3. Locate the failing step in the trace

Traces exist for demo runs (`demo:...`) and for `run:...` runs whose summary shows `traces` above 0 (the endpoint returned them). For `sample:*` snapshots, run files, and endpoint runs without traces, skip this step, say that no trace is available, and rely on step 2.

Where traces exist, call `inspect_trace` on the same rows of the head run. The verdict follows the expected fact through the pipeline:

- `retrieval`: the fact was never retrieved. Look at `top_k`, ranking and chunking.
- `context_assembly`: retrieved, but missing from the model input. Look at truncation limits and prompt building.
- `generation`: the model saw it and did not say it. Look at the prompt, the model, or output limits.
- `none`: this row is healthy in the trace; the score drop comes from elsewhere, so check another row.

If rows disagree, count the verdicts and go with the majority, and report the minority as a second issue.

## 4. State one hypothesis

One sentence that names the stage, the setting, and the mechanism. Example: "Retrieval: `top_k` fell from 3 to 1, so questions whose answer is in the second-ranked article lose it."

If the head's settings are known (`config` on the run), diff them against the baseline's first. A changed setting in the failing stage is the first suspect.

## 5. Test the fix

Call `run_pipeline` with the head's settings and **one** change, then `compare_runs` against the original baseline.

When several settings changed between the baseline and the head, revert them **one at a time**, each from the head's settings, and compare every one of those runs before you conclude. That shows which change matters; the first passing rerun is not the end if others are untested and cheap.

Restoring all settings at once reproduces the baseline. That is a rollback: it always "passes" and proves nothing about the cause. Mention it as the fallback, never as the confirmed fix, and do not compare the baseline with itself.

- Passes: the fix is confirmed. Report the before/after numbers, and how close the nearest metric came to the threshold. A pass within 0.01 of the threshold is fragile; say so.
- Still failing but better: keep the change, form the next hypothesis, repeat from step 2 on the new run.
- No change or worse: revert it and try the next suspect.

Stop after four reruns and report what you learned, even without a full fix.

## 6. Report

Cause, table, evidence rows, failing step, tested fix with numbers, open questions.
