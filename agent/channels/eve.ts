import { createHash } from "node:crypto";
import { eveChannel } from "eve/channels/eve";
import { httpBasic, localDev, placeholderAuth, vercelOidc, verifyHttpBasic, type AuthFn } from "eve/channels/auth";

// Set RAG_DOCTOR_WEB_PASSWORD on a deployment to let browsers in with a shared login
// (username "demo"). Without it, production browser requests are rejected.
const password = process.env.RAG_DOCTOR_WEB_PASSWORD;

/**
 * The web chat signs in once on the page (apps/web/proxy.ts) and gets an HttpOnly cookie.
 * Browsers do not reliably re-send a Basic login on background requests, so chat requests
 * are accepted on that cookie as well.
 */
function signInCookie(secret: string): AuthFn<Request> {
  const credentials = { username: "demo", password: secret };
  const expected = `rag_doctor_login=${createHash("sha256").update(`rag-doctor-web:${secret}`).digest("hex")}`;
  const header = `Basic ${Buffer.from(`demo:${secret}`).toString("base64")}`;
  return async (request) => {
    const cookies = (request.headers.get("cookie") ?? "").split(/;\s*/);
    if (!cookies.includes(expected)) return null;
    const result = await verifyHttpBasic(header, credentials);
    return result.ok ? result.sessionAuth : null;
  };
}

export default eveChannel({
  auth: [
    // Lets the eve TUI and your Vercel deployments reach the deployed agent.
    vercelOidc(),
    // Open on localhost for `eve dev` and the REPL; ignored in production.
    localDev(),
    ...(password
      ? [httpBasic({ username: "demo", password }, { realm: "Rag Doctor" }), signInCookie(password)]
      : [placeholderAuth()]),
  ],
});
