import { defineEval } from "eve/evals";

export default defineEval({
  description: "Reports no regression, and tests no fix, when the head run is within the threshold.",
  async test(t) {
    await t.send("Compare the demo pipeline with top_k=2 against the default settings. Did anything regress?");
    t.succeeded();
    t.calledTool("compare_runs");
    await t.judge("The reply says the comparison passed or that nothing regressed, and shows the metric numbers. It does not invent a failure.");
  },
});
