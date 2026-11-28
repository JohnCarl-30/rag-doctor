// Builds the corpus for the example docs pipeline from the installed eve documentation
// (Apache-2.0): `npm run corpus`.
import { readFileSync, writeFileSync } from "node:fs";

const PAGES = [
  "getting-started.mdx",
  "tools/index.mdx",
  "skills.mdx",
  "subagents/index.mdx",
  "evals/index.mdx",
  "concepts/state.md",
  "concepts/project-structure.mdx",
  "guides/auth-and-route-protection.md",
  "guides/frontend/index.mdx",
  "guides/frontend/nextjs.mdx",
  "guides/deployment/vercel.mdx",
  "channels/slack/index.mdx",
];

const root = new URL("../node_modules/eve/docs/", import.meta.url);
const pages = PAGES.map((path) => {
  const raw = readFileSync(new URL(path, root), "utf8");
  const title = /^title:\s*"?(.+?)"?\s*$/m.exec(raw)?.[1] ?? path;
  const text = raw
    .replace(/^---[\s\S]*?---\s*/, "")
    .replace(/<\/?[A-Z][^>]*>/g, "") // MDX components
    .replace(/<span id="[^"]*"\s*\/>\s*/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { id: path.replace(/(\/index)?\.mdx?$/, ""), title, text };
});

writeFileSync(new URL("../apps/web/lib/docs-rag/corpus.json", import.meta.url), `${JSON.stringify(pages)}\n`);
console.log(pages.map((page) => `${page.id}: ${page.text.length} chars`).join("\n"));
