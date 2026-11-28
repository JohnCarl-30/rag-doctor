import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

/**
 * With RAG_DOCTOR_WEB_PASSWORD set, the pages ask for the shared login (username "demo")
 * before they load, then remember it in an HttpOnly cookie. The agent checks that cookie
 * (or the login itself) on every chat request to /eve/v1/*, in agent/channels/eve.ts.
 * Browsers do not reliably re-send a Basic login on background requests, which is why
 * the cookie exists.
 *
 * Agent routes pass through untouched here, so Slack and health requests are never asked
 * for a browser login.
 */
const COOKIE = "rag_doctor_login";
const WEEK = 60 * 60 * 24 * 7;

const toBase64 = (text: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

async function cookieValue(password: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`rag-doctor-web:${password}`));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function proxy(request: NextRequest) {
  const password = process.env.RAG_DOCTOR_WEB_PASSWORD;
  if (password) {
    const basic = `Basic ${toBase64(`demo:${password}`)}`;
    const expected = await cookieValue(password);
    const hasCookie = request.cookies.get(COOKIE)?.value === expected;

    // The example pipeline is called by the agent, not a browser; it checks its own token.
    if (request.nextUrl.pathname.startsWith("/eve/") || request.nextUrl.pathname === "/api/docs-rag") return NextResponse.next();

    if (!hasCookie && request.headers.get("authorization") !== basic) {
      return new NextResponse("Sign in to use Rag Doctor.", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="Rag Doctor", charset="UTF-8"' },
      });
    }
    if (!hasCookie) {
      const response = NextResponse.next();
      response.cookies.set(COOKIE, expected, { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: WEEK });
      return response;
    }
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
