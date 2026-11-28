import { eveChannel } from "eve/channels/eve";
import { httpBasic, localDev, placeholderAuth, vercelOidc } from "eve/channels/auth";

// Set RAG_DOCTOR_WEB_PASSWORD on a deployment to let browsers in with a shared login
// (username "demo"). Without it, production browser requests are rejected.
const password = process.env.RAG_DOCTOR_WEB_PASSWORD;

export default eveChannel({
  auth: [
    // Lets the eve TUI and your Vercel deployments reach the deployed agent.
    vercelOidc(),
    // Open on localhost for `eve dev` and the REPL; ignored in production.
    localDev(),
    password ? httpBasic({ username: "demo", password }, { realm: "Rag Doctor" }) : placeholderAuth(),
  ],
});
