import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { load, save, storeTokens } from "./credentials.mjs";
import { makePkce } from "./pkce.mjs";

const CALLBACK_PATH = "/callback";
const CLIENT_NAME = "Apiway CLI";

export function openInBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    /* the URL is printed too */
  }
}

/** One client per Apiway address, registered once (RFC 7591); the loopback port may change on every sign-in. */
async function clientId(base, fetchImpl) {
  const saved = load(base);
  if (saved?.client_id) return saved.client_id;
  const res = await fetchImpl(`${base}/api/mcp/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: CLIENT_NAME,
      redirect_uris: [`http://127.0.0.1${CALLBACK_PATH}`],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (!res.ok) throw new Error(`Could not register the CLI with ${base} (HTTP ${res.status}).`);
  const { client_id } = await res.json();
  save(base, { client_id });
  return client_id;
}

/** A one-shot server on 127.0.0.1 (a free port) that takes the browser back with ?code=…&state=… */
export function startCallbackServer(state, timeoutMs) {
  let server;
  const code = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("No answer from the browser in 5 minutes. Run the command again."));
    }, timeoutMs);
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== CALLBACK_PATH) {
        res.writeHead(404).end();
        return;
      }
      const got = url.searchParams.get("code");
      const ok = Boolean(got) && url.searchParams.get("state") === state;
      res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8" });
      res.end(ok ? "<h2>Apiway CLI is signed in.</h2><p>Close this tab and go back to the terminal.</p>" : "<h2>Sign-in failed.</h2><p>Run the command again.</p>");
      clearTimeout(timer);
      server.close();
      if (ok) resolve(got);
      else reject(new Error(url.searchParams.get("error_description") || url.searchParams.get("error") || "The sign-in was not approved."));
    });
  });
  const port = new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  return { port, code };
}

/** The authorize URL for a PKCE pair, a state and a loopback redirect. */
function authorizeUrl(base, id, pkce, state, redirectUri) {
  const url = new URL(`${base}/api/mcp/oauth/authorize`);
  url.search = new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: redirectUri, code_challenge: pkce.challenge, code_challenge_method: "S256", scope: "mcp", state }).toString();
  return url.toString();
}

async function exchange(base, fetchImpl, id, code, redirectUri, verifier) {
  const res = await fetchImpl(`${base}/api/mcp/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier, client_id: id }).toString(),
  });
  if (!res.ok) throw new Error(`Apiway did not accept the sign-in (HTTP ${res.status}): ${(await res.text()).slice(0, 200)}`);
  const entry = storeTokens(id, await res.json());
  save(base, entry);
  return entry;
}

/** A fixed port for the browserless sign-in: the browser lands on a page that does not open, and its address carries the code. */
const REMOTE_PORT = 53682;

/**
 * Sign-in where no browser can open (a cloud sandbox, SSH, CI): step 1 prints the link and keeps the PKCE secret in the
 * credentials file; the person opens the link on any computer, approves, and copies the address the browser ends on;
 * step 2 (`login --finish <address>`) trades its code for tokens. The code lives 10 minutes.
 */
export async function loginRemoteStart(base, { fetchImpl = fetch, log = console.log } = {}) {
  const id = await clientId(base, fetchImpl);
  const pkce = makePkce();
  const state = randomBytes(16).toString("base64url");
  const redirectUri = `http://127.0.0.1:${REMOTE_PORT}${CALLBACK_PATH}`;
  save(base, { ...(load(base) ?? {}), client_id: id, pending: { verifier: pkce.verifier, state, redirect_uri: redirectUri, at: Date.now() } });
  const url = authorizeUrl(base, id, pkce, state, redirectUri);
  log(
    `1. Open this link on any computer where you can sign in to Apiway:\n${url}\n\n` +
      `2. Approve. The browser then shows a page that does not open — that is expected.\n` +
      `3. Copy the whole address from the browser's address bar and run:\n   npx -y @apiway/cli login --finish "<the address>"\n\nThe link works for 10 minutes.`,
  );
  return url;
}

export async function loginRemoteFinish(base, address, { fetchImpl = fetch } = {}) {
  const saved = load(base);
  const pending = saved?.pending;
  if (!pending) throw new Error("No sign-in was started here. Run `npx -y @apiway/cli login --no-browser` first.");
  let url;
  try {
    url = new URL(String(address).trim());
  } catch {
    throw new Error("That is not an address. Copy the whole address from the browser's address bar.");
  }
  const code = url.searchParams.get("code");
  if (!code) throw new Error(url.searchParams.get("error_description") || "The address has no code — approve the sign-in first.");
  if (url.searchParams.get("state") !== pending.state) throw new Error("This address belongs to another sign-in. Run `npx -y @apiway/cli login --no-browser` again.");
  return exchange(base, fetchImpl, saved.client_id, code, pending.redirect_uri, pending.verifier);
}

export async function login(base, { fetchImpl = fetch, log = console.log, open = openInBrowser, timeoutMs = 5 * 60_000 } = {}) {
  const id = await clientId(base, fetchImpl);
  const pkce = makePkce();
  const state = randomBytes(16).toString("base64url");
  const callback = startCallbackServer(state, timeoutMs);
  const port = await callback.port;
  const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
  const url = authorizeUrl(base, id, pkce, state, redirectUri);
  log(`Opening the browser to sign in to Apiway. If it does not open, go to:\n${url}\n`);
  open(url.toString());
  const code = await callback.code;
  return exchange(base, fetchImpl, id, code, redirectUri, pkce.verifier);
}
