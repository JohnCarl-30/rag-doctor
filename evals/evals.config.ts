import { defineEvalConfig } from "eve/evals";

export default defineEvalConfig({
  // Each eval is a full investigation with several tool calls.
  timeoutMs: 300_000,
  maxConcurrency: 2,
});
