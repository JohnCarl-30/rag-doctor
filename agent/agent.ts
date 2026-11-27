import { defineAgent } from "eve";
import { anthropic } from "eve/models/anthropic";

export default defineAgent({
  // Calls the Anthropic API directly and reads ANTHROPIC_API_KEY.
  model: anthropic(),
  reasoning: "high",
});
