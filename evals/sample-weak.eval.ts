import { defineEval } from "eve/evals";
import { includes } from "eve/evals/expect";

export default defineEval({
  description: "Diagnoses the bundled rag-eval-harness snapshots, where a weaker retriever cut context recall.",
  async test(t) {
    const turn = await t.send("Why did sample:nimbus-weak get worse than sample:nimbus-baseline?");
    t.succeeded();
    t.calledTool("compare_runs");
    t.calledTool("row_detail");
    t.check(turn.reply ?? "", includes("context_recall"));
    await t.judge(
      "The reply attributes the drop to retrieval returning fewer or different contexts, cites context_recall falling from about 0.88 to about 0.74, " +
        "and makes clear that these snapshots cannot be rerun or traced, so no fix was verified.",
    );
  },
});
