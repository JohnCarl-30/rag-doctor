import { answer, DEFAULT_CONFIG, parseConfig } from "@/lib/docs-rag/pipeline";

export const maxDuration = 60;

/**
 * POST { "question": "...", "config": { top_k, chunking, ... } }
 *   -> { "answer", "retrieved_contexts", "abstained", "config", "trace" }
 * The contract Rag Doctor's run_pipeline tool calls. With RAG_DOCTOR_SUT_TOKEN set,
 * callers must send it as a bearer token, because each call spends model credits.
 */
export async function POST(request: Request) {
  const token = process.env.RAG_DOCTOR_SUT_TOKEN;
  if (token && request.headers.get("authorization") !== `Bearer ${token}`) {
    return Response.json({ error: "Send the pipeline token as a bearer token." }, { status: 401 });
  }
  let body: { question?: unknown; config?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question || question.length > 500) return Response.json({ error: "`question` must be a string of 1 to 500 characters." }, { status: 400 });
  try {
    return Response.json(await answer(question, parseConfig(body.config)));
  } catch (error) {
    return Response.json({ error: `Pipeline failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300) }, { status: 502 });
  }
}

export function GET() {
  return Response.json({ service: "eve-docs-rag", usage: 'POST { "question": "...", "config": {...} }', defaults: DEFAULT_CONFIG });
}
