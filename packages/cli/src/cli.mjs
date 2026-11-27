import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { accessToken, baseUrl, load, save } from "./credentials.mjs";
import { login, loginRemoteFinish, loginRemoteStart, openInBrowser } from "./login.mjs";
import { callTool } from "./rpc.mjs";
import { ANON_ARCHIVE_MAX_BYTES, anonymousCaller, tokenFor } from "./anonymous.mjs";
import { uploadArchive } from "./upload.mjs";
import { localEnvFiles, parseEnv, PLATFORM_KEYS, portProblems } from "./checks.mjs";
import { scanForSecrets } from "./secrets.mjs";
import { listFiles, packFolder } from "./tar.mjs";

export const VERSION = "0.2.0";
const SOURCES = ["cli", "button", "template", "claim", "mcp"];
const DONE = new Set(["live", "failed", "needs_confirmation"]);

const HELP = `Apiway CLI ${VERSION} — host any project on Apiway: an address, its own Postgres and a preview.

Usage:
  npx -y @apiway/cli login                 Sign in (opens the browser)
      --no-browser                      No browser here (SSH, a cloud sandbox): a link to open anywhere, then
  npx -y @apiway/cli login --finish "<address>"   the address the browser ended on
  npx -y @apiway/cli deploy                Upload this folder and update the preview
      --publish                         Also publish it to the live address
      --name <name>                     The app's name on first deploy (default: package.json name)
      --dir <folder>                    Deploy another folder (default: the current one)
      --json                            Print the result as JSON
      --anonymous                       Without an account: a preview and a link to claim it (deleted after 7 days)
      --app <folder>                    In a monorepo: which app to deploy (kept in apiway.json)
      --skip-typecheck                  Do not run tsc before the upload
      --from <cli|button|template|claim|mcp>  Where the deploy came from (statistics)
  npx -y @apiway/cli open                  Open the preview in the browser
  npx -y @apiway/cli screenshot [/page]    Save a PNG of a preview page as the owner sees it (--mode mobile, --out file)
  npx -y @apiway/cli wake                  Wake a sleeping preview
  npx -y @apiway/cli status                The app's state, versions and addresses
  npx -y @apiway/cli logs [--published] [--lines N]
  npx -y @apiway/cli env set KEY=VALUE …   Save secrets (never put them in code)
  npx -y @apiway/cli env push [.env]    Save every key of a .env file as secrets (DATABASE_URL, PORT stay Apiway's)
  npx -y @apiway/cli token                 Print a token for APIWAY_TOKEN (CI, sandboxes; valid 30 days)
  npx -y @apiway/cli logout

Exit codes: 0 done · 1 failed · 2 needs a paid plan (the message is for the owner) · 3 the owner must confirm in Apiway.
The app's slug is kept in apiway.json in the folder. APIWAY_URL changes the Apiway address.`;

export function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2);
      if (v !== undefined) flags[k] = v;
      else if (["name", "dir", "from", "lines", "app", "out", "mode", "finish"].includes(k)) flags[k] = argv[++i];
      else flags[k] = true;
    } else rest.push(a);
  }
  return { cmd: rest[0], args: rest.slice(1), flags };
}

function readProject(dir) {
  const p = join(dir, "apiway.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}

function writeProject(dir, data) {
  writeFileSync(join(dir, "apiway.json"), JSON.stringify(data, null, 2) + "\n");
}

function appName(dir, flags) {
  if (flags.name) return String(flags.name);
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (pkg.name) return String(pkg.name).replace(/^@[^/]+\//, "");
  } catch {
    /* no package.json */
  }
  return basename(dir);
}

function requireSlug(dir) {
  const project = readProject(dir);
  if (!project?.slug) throw new Error("No apiway.json here. Run `npx -y @apiway/cli deploy` first.");
  return project;
}

/** The same check Apiway's own upload command runs for Next.js (blocking); for another TypeScript project a warning. */
function typecheck(dir) {
  const tsc = join(dir, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");
  if (!existsSync(tsc) || !existsSync(join(dir, "tsconfig.json"))) return null;
  const next = existsSync(join(dir, "node_modules/next/image-types/global.d.ts"));
  if (!next) {
    const r = spawnSync(tsc, ["--noEmit", "-p", "tsconfig.json"], { cwd: dir, encoding: "utf8", shell: process.platform === "win32" });
    return r.status === 0 ? null : { warn: true, out: (r.stdout || r.stderr || "").trim() };
  }
  const cfg = join(dir, ".apiway-typecheck.json");
  writeFileSync(cfg, JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { incremental: false }, files: ["node_modules/next/image-types/global.d.ts"], include: ["next-env.d.ts", "**/*.ts", "**/*.tsx"], exclude: ["node_modules", ".next", ".data"] }));
  try {
    const r = spawnSync(tsc, ["--noEmit", "-p", cfg], { cwd: dir, encoding: "utf8", shell: process.platform === "win32" });
    return r.status === 0 ? null : { warn: false, out: (r.stdout || r.stderr || "").trim() };
  } finally {
    rmSync(cfg, { force: true });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
export const EXIT = { ok: 0, failed: 1, needsPayment: 2, needsPerson: 3 };
/** The Free refusal that only asks to wait (free-build-limit.ts → freeBuildMessage, reason «busy»). */
export const BUILDS_ONE_AT_A_TIME = /one app builds at a time/i;
const PAY_LINK = /https?:\/\/\S+(?:\/app\/account\?tab=billing|\/pricing)\S*/;

/** A refusal that only money unlocks: Apiway's limit texts always carry the plans link. */
export function paymentNeeded(text) {
  const m = PAY_LINK.exec(text || "");
  return m ? m[0].replace(/[).,;:]+$/, "") : null;
}

/** A workspace root (npm/yarn/pnpm workspaces, Turborepo): the app folders it holds that can run, or null. */
export function monorepoApps(dir) {
  let pkg = null;
  try {
    pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    /* none */
  }
  const isRoot = Boolean(pkg?.workspaces) || existsSync(join(dir, "pnpm-workspace.yaml")) || existsSync(join(dir, "turbo.json"));
  if (!isRoot) return null;
  const apps = [];
  for (const group of ["apps", "packages", "services"]) {
    let names = [];
    try {
      names = readdirSync(join(dir, group));
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        const p = JSON.parse(readFileSync(join(dir, group, name, "package.json"), "utf8"));
        const deps = { ...p.dependencies, ...p.devDependencies };
        if (deps.next || p.scripts?.start || (group === "apps" && p.scripts?.build)) apps.push(`${group}/${name}`);
      } catch {
        /* not a package */
      }
    }
  }
  return apps;
}

function biggest(files, n = 5) {
  return files
    .filter((f) => f.type === "file")
    .sort((a, b) => b.size - a.size)
    .slice(0, n)
    .map((f) => `  ${(f.size / 1024 / 1024).toFixed(1)} MB  ${f.rel}`)
    .join("\n");
}

export async function deploy(flags, { base = baseUrl(), log = console.log, call: signedInCall = callTool, fetchImpl = fetch, anonPath } = {}) {
  const dir = resolve(String(flags.dir || process.cwd()));
  // Without an account: --anonymous, or an app made that way whose token this computer keeps (until it is claimed).
  const known = readProject(dir);
  let anonymous = flags.anonymous === true || Boolean(known?.slug && known.anonymous && tokenFor(base, known.slug, anonPath));
  if (anonymous && flags.publish) throw new Error("An app without an account cannot be published. Claim it first (the claim link), then: npx -y @apiway/cli login && npx -y @apiway/cli deploy --publish");
  let call = anonymous ? anonymousCaller({ fetchImpl, path: anonPath }) : signedInCall;
  const json = flags.json === true;
  const say = json ? () => {} : log;
  const source = SOURCES.includes(flags.from) ? flags.from : "cli";
  let project = readProject(dir);
  const out = (result, message, code) => {
    if (json) log(JSON.stringify({ ...result, ...(message ? { message } : {}) }, null, 2));
    else if (message) log(message);
    return code;
  };
  const stop = (r, result) => {
    const pay = paymentNeeded(r.text);
    if (pay) {
      if (!json) log("\n=== Apiway needs a paid plan for this. Tell the owner: ===\n");
      return out({ ...result, status: "needs_payment", needs_payment: true, pay_url: pay }, r.text, EXIT.needsPayment);
    }
    return out({ ...result, status: "failed" }, r.text, EXIT.failed);
  };

  // A monorepo without its own Dockerfile: Apiway builds ONE app of it, named by --app (kept in apiway.json).
  if (!existsSync(join(dir, "Dockerfile"))) {
    const apps = monorepoApps(dir);
    const appDir = flags.app ? String(flags.app).replace(/^\.\//, "").replace(/\/+$/, "") : project?.appDir ?? (apps?.length === 1 ? apps[0] : null);
    if (apps && !appDir) {
      throw new Error(`This is a monorepo. Say which app to deploy: npx -y @apiway/cli deploy --app <folder>${apps.length ? `\nApps found: ${apps.join(", ")}` : ""}`);
    }
    if (appDir && !existsSync(join(dir, appDir, "package.json"))) throw new Error(`No package.json in ${appDir}.`);
    if (appDir && project?.appDir !== appDir) {
      project = { ...(project ?? {}), appDir };
      if (project.slug) writeProject(dir, project);
    }
  }

  const files = listFiles(dir);
  const leaks = scanForSecrets(files);
  if (leaks.length) {
    throw new Error(`A key is written in the code — not uploaded:\n${leaks.map((l) => `  ${l.file}: ${l.label}`).join("\n")}\nMove it to a secret: npx -y @apiway/cli env set NAME=value, and read process.env.NAME in the code.`);
  }
  const types = flags["skip-typecheck"] ? null : typecheck(dir);
  if (types && !types.warn) throw new Error(`TypeScript errors — fix them before the upload:\n${types.out.split("\n").slice(0, 30).join("\n")}`);
  if (types?.warn) say(`Warning: TypeScript reports errors (the upload goes on):\n${types.out.split("\n").slice(0, 10).join("\n")}\n`);
  const ports = portProblems(files);
  if (ports.length) {
    say(`Warning: Apiway sends traffic to $PORT (3000), but the server listens on a fixed port:\n${ports.slice(0, 5).map((p) => `  ${p.file}:${p.line} — ${p.port}`).join("\n")}\nUse process.env.PORT (Python: os.environ["PORT"]) with 3000 as the fallback, or the app starts and answers nothing.\n`);
  }
  for (const env of localEnvFiles(dir)) {
    say(`Not uploaded: ${env.name} holds ${env.keys.length} key(s) (${env.keys.slice(0, 6).join(", ")}${env.keys.length > 6 ? ", …" : ""}). The app gets them only as secrets: npx -y @apiway/cli env push ${env.name}\n`);
  }

  const justCreated = !project?.slug;
  if (!project?.slug) {
    const name = appName(dir, flags);
    say(`Creating the app «${name}» on Apiway…`);
    const r = await call(base, "create_code_app", { name, own_code: true, source });
    if (r.isError || !r.data.slug) return stop(r, { slug: null });
    project = { ...(project ?? {}), slug: r.data.slug, preview: r.data.preview, editor: r.data.editor, ...(anonymous ? { anonymous: true } : {}) };
    writeProject(dir, project);
    if (r.data.freePlan) say(r.text.split("\n").slice(1).join("\n"));
  }
  // apiway.json travels with the code: the build reads appDir from it.
  if (project.appDir && !files.some((f) => f.rel === "apiway.json")) {
    const abs = join(dir, "apiway.json");
    const st = statSync(abs);
    files.push({ rel: "apiway.json", abs, type: "file", mode: st.mode, mtime: st.mtimeMs, size: st.size });
  }
  const packed = packFolder(dir, files);
  const result = { slug: project.slug, status: "uploading", version: null, preview_url: project.preview ?? null, editor_url: project.editor ?? null, url: null };
  if (anonymous && packed.archive.length > ANON_ARCHIVE_MAX_BYTES) {
    throw new Error(`The archive is ${(packed.archive.length / 1024 / 1024).toFixed(0)} MB — an app without an account takes up to 100 MB. Biggest files:\n${biggest(files)}\nLeave them out (.gitignore); videos and big data are uploaded by the running app, not with the code.`);
  }
  if (packed.archive.length > MAX_ARCHIVE_BYTES) {
    throw new Error(`The archive is ${(packed.archive.length / 1024 / 1024).toFixed(0)} MB — over Apiway's 100 MB limit. Biggest files:\n${biggest(files)}\nAdd them to .gitignore (videos: host them on YouTube or a CDN), then deploy again.`);
  }

  // The signed link lives 15 minutes, so it is asked for only once the archive is ready.
  let start = await call(base, "start_preview_update", { slug: project.slug });
  // The person claimed the app made without an account: from now on it is theirs, deployed under their sign-in.
  if (anonymous && start.gone) {
    if (!(process.env.APIWAY_TOKEN || load(base)?.access_token)) {
      throw new Error("This app was claimed — it belongs to an Apiway account now. Sign in as that account to go on deploying: npx -y @apiway/cli login");
    }
    const { anonymous: _was, ...rest } = project;
    writeProject(dir, (project = rest));
    anonymous = false;
    call = signedInCall;
    say("The app was claimed — deploying under your Apiway account from now on.");
    start = await call(base, "start_preview_update", { slug: project.slug });
  }
  // Free builds one app at a time: another of the person's apps is building — wait for it instead of giving up.
  for (let tries = 0; start.isError && BUILDS_ONE_AT_A_TIME.test(start.text) && tries < 20; tries++) {
    if (!tries) say("Another of your apps is building (the Free plan builds one at a time) — waiting for it…");
    await sleep(30_000);
    start = await call(base, "start_preview_update", { slug: project.slug });
  }
  if (start.isError) return stop(start, result);
  if (!start.data.upload_url) throw new Error("This Apiway server does not hand out upload links yet. Update the CLI or try later.");
  result.version = start.data.version ?? null;
  say(`Uploading ${packed.count} files (${(packed.archive.length / 1024 / 1024).toFixed(1)} MB)…`);
  await uploadArchive({
    base,
    uploadUrl: start.data.upload_url,
    contentType: start.data.upload_content_type,
    archive: packed.archive,
    updateId: start.data.update_id,
    anonToken: anonymous ? tokenFor(base, project.slug, anonPath)?.token ?? null : null,
    fetchImpl,
    say,
  });

  say("Building…");
  let r = await call(base, "finish_preview_update", { update_id: start.data.update_id });
  const deadline = Date.now() + 25 * 60_000;
  let toldRoom = false;
  while (!r.isError && !DONE.has(r.data.status) && Date.now() < deadline) {
    if (r.data.waits_for_room && !toldRoom) {
      say("Built. Waiting for room on Apiway's server — it starts by itself…");
      toldRoom = true;
    }
    await sleep(r.data.waits_for_room ? 10_000 : 2000);
    r = await call(base, "get_preview_update_status", { update_id: start.data.update_id });
  }
  const status = r.data.status ?? (r.isError ? "failed" : "building");
  const preview = r.data.preview ?? project.preview;
  if (preview && preview !== project.preview) writeProject(dir, (project = { ...project, preview }));
  Object.assign(result, { status, version: r.data.version ?? result.version, preview_url: preview ?? null });

  if (status === "needs_confirmation") {
    if (!json) log("\n=== The owner must confirm this version in Apiway — it deletes data. Tell the owner: ===\n");
    return out({ ...result, needs_person: true }, `${r.text}\n\nConfirm or refuse: ${project.editor ?? "the app's page in Apiway"}`, EXIT.needsPerson);
  }
  if (status === "failed" || r.isError) return stop(r, result);
  if (status !== "live") return out(result, `Still ${status} after 25 minutes. Check again: npx -y @apiway/cli status`, EXIT.failed);

  say(`Preview: ${preview}`);
  if (justCreated) {
    say("Good to know: DATABASE_URL is there while the app runs, not during the build; create tables at start (put the migration in the start command); the app's disk is wiped by every version — keep files in the database.");
  }
  if (anonymous) {
    const t = tokenFor(base, project.slug, anonPath);
    Object.assign(result, { claim_url: t?.claim_url ?? null, expires_at: t?.expires_at ?? null, anonymous: true });
    say(`\nThis app has no owner yet. To keep it, open this link and sign in to Apiway:\n${t?.claim_url}\nWithout that it is deleted on ${t?.expires_at ? new Date(t.expires_at).toUTCString() : "in 7 days"}.`);
    say("Visitors see a short warning before the preview opens.");
    if (json) log(JSON.stringify(result, null, 2));
    return EXIT.ok;
  }
  say("The preview opens only for its owner (a request without the owner's sign-in gets the sign-in page). See a page as the owner: npx -y @apiway/cli screenshot /");
  if (flags.publish) {
    const p = await call(base, "publish_code_app", { slug: project.slug, confirm: true });
    if (p.isError) return stop(p, result);
    say(p.text);
    result.url = p.data.url ?? null;
  }
  if (json) log(JSON.stringify(result, null, 2));
  return EXIT.ok;
}

/** A newer @apiway/cli on npm, or null. Never slows a run: 1.5 s at most, silent on any failure. */
export async function newerVersion(fetchImpl = fetch, current = VERSION) {
  if (process.env.APIWAY_NO_UPDATE_CHECK) return null;
  try {
    const res = await fetchImpl("https://registry.npmjs.org/@apiway/cli/latest", { signal: AbortSignal.timeout(1500) });
    const latest = res.ok ? (await res.json()).version : null;
    const n = (v) => String(v).split(".").map(Number);
    if (!latest) return null;
    const [a, b] = [n(latest), n(current)];
    for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0) ? latest : null;
    return null;
  } catch {
    return null;
  }
}

export async function main(argv, deps = {}) {
  const { cmd, args, flags } = parseArgs(argv);
  const base = deps.base ?? baseUrl();
  const log = deps.log ?? console.log;
  const call = deps.call ?? callTool;
  const dir = resolve(String(flags.dir || process.cwd()));
  if (flags.version || cmd === "version") return log(VERSION), 0;
  switch (cmd) {
    case "login": {
      if (flags.finish) {
        await loginRemoteFinish(base, flags.finish === true ? args[0] : flags.finish);
        log("Signed in. Next: npx -y @apiway/cli deploy");
        return 0;
      }
      // No screen to open a browser on (SSH, a cloud sandbox, CI): the two-step sign-in.
      if (flags["no-browser"] || (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)) {
        await loginRemoteStart(base, { log });
        return 0;
      }
      await login(base, { log });
      log("Signed in. Next: npx -y @apiway/cli deploy");
      return 0;
    }
    case "logout": {
      const entry = load(base);
      if (entry?.refresh_token) {
        await fetch(`${base}/api/mcp/oauth/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: entry.refresh_token, client_id: entry.client_id }).toString() }).catch(() => {});
      }
      save(base, entry?.client_id ? { client_id: entry.client_id } : null);
      log("Signed out.");
      return 0;
    }
    case "token": {
      log(await accessToken(base, { force: true }));
      if (process.stderr.isTTY) console.error("Valid 30 days. Put it in APIWAY_TOKEN; `npx -y @apiway/cli logout` ends it.");
      return 0;
    }
    case "deploy": {
      const update = deps.call ? Promise.resolve(null) : newerVersion();
      const code = await deploy(flags, { base, log, call });
      const latest = await update;
      if (latest) console.error(`\napiway: version ${latest} is out (this is ${VERSION}). npx -y @apiway/cli@latest deploy takes it.`);
      return code;
    }
    case "open": {
      const p = requireSlug(dir);
      const url = p.preview ?? p.editor;
      if (!url) throw new Error("No preview yet. Run `npx -y @apiway/cli deploy`.");
      openInBrowser(url);
      log(url);
      return 0;
    }
    case "screenshot": {
      const p = requireSlug(dir);
      const page = args[0] || "/";
      const r = await call(base, "code_app_preview", { slug: p.slug, action: "screenshot", page, mode: flags.mode === "mobile" ? "mobile" : "desktop" });
      if (!r.image) {
        log(r.text || "No screenshot.");
        return EXIT.failed;
      }
      const file = resolve(String(flags.out || `apiway-${p.slug}${page === "/" ? "" : page.replace(/[^\w-]+/g, "-")}.png`));
      writeFileSync(file, Buffer.from(r.image, "base64"));
      log(file);
      return EXIT.ok;
    }
    case "status": {
      const p = requireSlug(dir);
      const r = await call(base, "get_code_app", { slug: p.slug });
      log(r.text);
      return r.isError ? EXIT.failed : EXIT.ok;
    }
    case "wake": {
      const p = requireSlug(dir);
      const r = await call(base, "code_app_preview", { slug: p.slug, action: "wake" });
      log(r.text);
      return r.isError ? EXIT.failed : EXIT.ok;
    }
    case "logs": {
      const p = requireSlug(dir);
      const r = await call(base, "get_code_app_logs", { slug: p.slug, slot: flags.published ? "published" : "preview", ...(flags.lines ? { lines: Number(flags.lines) } : {}) });
      log(r.text);
      return r.isError ? 1 : 0;
    }
    case "env": {
      const vars = {};
      if (args[0] === "push") {
        const file = resolve(dir, args[1] || ".env");
        if (!existsSync(file)) throw new Error(`No ${args[1] || ".env"} here.`);
        for (const [k, v] of Object.entries(parseEnv(readFileSync(file, "utf8")))) if (!PLATFORM_KEYS.has(k)) vars[k] = v;
        if (!Object.keys(vars).length) throw new Error("Nothing to push: the file holds no KEY=value lines (DATABASE_URL, PORT and APP_URL are set by Apiway).");
      } else if (args[0] === "set" && args.length >= 2) {
        for (const pair of args.slice(1)) {
          const i = pair.indexOf("=");
          if (i < 1) throw new Error(`Not KEY=VALUE: ${pair}`);
          vars[pair.slice(0, i)] = pair.slice(i + 1);
        }
      } else throw new Error("Usage: npx -y @apiway/cli env set KEY=VALUE …  or  npx -y @apiway/cli env push [.env]");
      const p = requireSlug(dir);
      const envCall = p.anonymous && tokenFor(base, p.slug) ? anonymousCaller() : call;
      const r = await envCall(base, "set_code_app_env", { slug: p.slug, vars, confirm: true });
      log(r.text);
      return r.isError ? 1 : 0;
    }
    case undefined:
    case "help":
      log(HELP);
      return 0;
    default:
      log(HELP);
      return 1;
  }
}
