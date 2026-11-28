import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

/**
 * With RAG_DOCTOR_WEB_PASSWORD set, the pages ask for the shared login (username "demo")
 * before they load. The browser then sends the same login with the chat's requests to
 * /eve/v1/*, where agent/channels/eve.ts checks it again. Agent routes are left to that
 * check, so Slack and health requests are not asked for a browser login.
 */
function needsLogin(request: NextRequest): boolean {
  const password = process.env.RAG_DOCTOR_WEB_PASSWORD;
  if (!password || request.nextUrl.pathname.startsWith("/eve/")) return false;
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Basic ")) return true;
  try {
    return atob(header.slice("Basic ".length)) !== `demo:${password}`;
  } catch {
    return true;
  }
}

export function proxy(request: NextRequest) {
  if (needsLogin(request)) {
    return new NextResponse("Sign in to use Rag Doctor.", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="Rag Doctor", charset="UTF-8"' },
    });
  }
  const routerHost = process.env.VERCEL_URL;
  const forwardedHost = request.headers.get("x-forwarded-host");
  if (process.env.__VERCEL_DEV_RUNNING === "1" && routerHost && forwardedHost !== routerHost) {
    const target = request.nextUrl.clone();
    target.protocol = "http:";
    target.host = routerHost;
    return NextResponse.redirect(target);
  }
  return NextResponse.next();
}
