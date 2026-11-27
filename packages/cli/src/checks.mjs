import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const CODE = /\.(?:[cm]?[jt]sx?|py|go|rb)$|(?:^|\/)(?:Procfile|Dockerfile|package\.json)$/;

/**
 * Places where the server listens on a fixed port other than Apiway's $PORT (3000): the container starts, nobody
 * answers, and the agent sees a silent app. A warning before the upload, never a refusal. Pure over file contents.
 */
export function portProblems(files, read = (f) => readFileSync(f.abs, "utf8")) {
  const out = [];
  for (const f of files) {
    if (f.type !== "file" || f.size > 512 * 1024 || !CODE.test(f.rel) || f.rel.includes("/test")) continue;
    let text;
    try {
      text = read(f);
    } catch {
      continue;
    }
    text.split("\n").forEach((line, i) => {
      if (/PORT/.test(line)) return; // reads the port from the environment
      const m =
        /\.listen\(\s*(\d{2,5})\b/.exec(line) ??
        /(?:^|\s)EXPOSE\s+(\d{2,5})\b/.exec(line) ??
        /--port[= ](\d{2,5})\b/.exec(line) ??
        /\bport\s*=\s*(\d{2,5})\b/.exec(line) ??
        /(?:next start|serve|vite preview)[^"\n]*\s(?:-p|-l|--port)\s+(\d{2,5})\b/.exec(line);
      if (m && m[1] !== "3000") out.push({ file: f.rel, line: i + 1, port: Number(m[1]) });
    });
  }
  return out;
}

/** KEY=value lines of a .env file → { KEY: value } (quotes stripped, comments and `export` ignored). Pure. */
export function parseEnv(text) {
  const vars = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) continue;
    let value = line.slice(i + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    vars[key] = value;
  }
  return vars;
}

/** Keys Apiway sets itself: never pushed from a local .env (a laptop's DATABASE_URL would point the app at the laptop). */
export const PLATFORM_KEYS = new Set(["DATABASE_URL", "APP_URL", "APIWAY_APP_TOKEN", "PORT", "HOSTNAME", "NODE_ENV"]);

/** .env files at the folder's root that are not uploaded, with the names (never the values) of what they hold. */
export function localEnvFiles(dir) {
  const found = [];
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    const p = join(dir, name);
    if (!existsSync(p)) continue;
    const keys = Object.keys(parseEnv(readFileSync(p, "utf8"))).filter((k) => !PLATFORM_KEYS.has(k));
    if (keys.length) found.push({ name, keys });
  }
  return found;
}
