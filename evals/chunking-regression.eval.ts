import { defineEval } from "eve/evals";
import { includes } from "eve/evals/expect";

export default defineEval({
  description: "Finds that paragraph chunking with top_k=1 broke retrieval, and confirms a fix with a rerun.",
  async test(t) {
    const turn = await t.send(
      "Our demo pipeline got worse after a deploy. The new settings are chunking=paragraph and top_k=1; before it ran on the defaults. Find the cause and test a fix.",
    );
    t.succeeded();
    t.calledSkill("diagnose-regression");
    t.calledTool("compare_runs");
    t.calledTool("row_detail");
    t.calledTool("inspect_trace");
    t.calledTool("run_pipeline");
    t.check(turn.reply ?? "", includes(/retriev/i));
    await t.judge(
      "The reply names retrieval as the failing stage, cites at least one row index with before and after scores, " +
        "and reports a rerun whose comparison against the baseline passed. It does not claim a fix without such a rerun.",
    );
  },
});
