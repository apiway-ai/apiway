import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { gzipSync } from "node:zlib";

/** The same folders and files Apiway's own upload leaves out (lib/code-apps/service-deploys.ts → startUpload). */
const EXCLUDED_NAMES = new Set(["node_modules", ".next", ".data", ".git"]);

export function isExcluded(name) {
  return EXCLUDED_NAMES.has(name) || name.startsWith(".env");
}

/** Inside a git repository: the files git keeps or would keep (.gitignore honoured), else null. */
function gitFiles(root) {
  try {
    const out = execFileSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
    return out.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * Every file and link that goes into the archive, as posix paths. In a git repository .gitignore decides (dist,
 * coverage and big ignored files stay home); node_modules, .next, .data, .git and .env* never go, ignored or not.
 */
export function listFiles(root, { git = true } = {}) {
  const tracked = git ? gitFiles(root) : null;
  if (tracked) {
    const out = [];
    for (const rel of [...new Set(tracked)].sort()) {
      if (rel.split("/").some(isExcluded)) continue;
      const abs = join(root, ...rel.split("/"));
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        continue; // deleted, not committed yet
      }
      if (st.isSymbolicLink()) out.push({ rel, abs, type: "link", mode: st.mode, mtime: st.mtimeMs });
      else if (st.isFile()) out.push({ rel, abs, type: "file", mode: st.mode, mtime: st.mtimeMs, size: st.size });
    }
    return out;
  }
  return walkFiles(root);
}

function walkFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (isExcluded(name)) continue;
      const abs = join(dir, name);
      const st = lstatSync(abs);
      const rel = relative(root, abs).split(sep).join("/");
      if (st.isDirectory()) {
        out.push({ rel, abs, type: "dir", mode: st.mode, mtime: st.mtimeMs });
        walk(abs);
      } else if (st.isSymbolicLink()) out.push({ rel, abs, type: "link", mode: st.mode, mtime: st.mtimeMs });
      else if (st.isFile()) out.push({ rel, abs, type: "file", mode: st.mode, mtime: st.mtimeMs, size: st.size });
    }
  };
  walk(root);
  return out;
}

function octal(n, len) {
  return n.toString(8).padStart(len - 1, "0") + "\0";
}

function header(name, { size = 0, mode = 0o644, mtime = Date.now(), type = "0", link = "" }) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write(octal(mode & 0o7777, 8), 100);
  h.write(octal(0, 8), 108);
  h.write(octal(0, 8), 116);
  h.write(octal(size, 12), 124);
  h.write(octal(Math.floor(mtime / 1000), 12), 136);
  h.write("        ", 148);
  h.write(type, 156);
  h.write(link, 157, 100, "utf8");
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(octal(sum, 7) + " ", 148);
  return h;
}

function pad(len) {
  return Buffer.alloc((512 - (len % 512)) % 512);
}

/** A PAX record for a name ustar cannot hold (longer than 100 bytes, or a long link target). */
function pax(fields) {
  let body = "";
  for (const [k, v] of Object.entries(fields)) {
    const rest = ` ${k}=${v}\n`;
    let len = Buffer.byteLength(rest) + 1;
    while (String(len).length + Buffer.byteLength(rest) !== len) len = String(len).length + Buffer.byteLength(rest);
    body += `${len}${rest}`;
  }
  const buf = Buffer.from(body, "utf8");
  return [header("PaxHeader", { size: buf.length, type: "x" }), buf, pad(buf.length)];
}

/** A gzipped ustar archive of root, without node_modules, .next, .data, .git and .env*. */
export function packFolder(root, files = listFiles(root)) {
  const parts = [];
  for (const f of files) {
    const name = f.type === "dir" ? `${f.rel}/` : f.rel;
    const link = f.type === "link" ? readlinkSync(f.abs) : "";
    const long = {};
    if (Buffer.byteLength(name) > 100) long.path = name;
    if (Buffer.byteLength(link) > 100) long.linkpath = link;
    if (Object.keys(long).length) parts.push(...pax(long));
    const shortName = long.path ? name.slice(-100) : name;
    if (f.type === "file") {
      const data = readFileSync(f.abs);
      parts.push(header(shortName, { size: data.length, mode: f.mode, mtime: f.mtime }), data, pad(data.length));
    } else if (f.type === "dir") parts.push(header(shortName, { mode: f.mode, mtime: f.mtime, type: "5" }));
    else parts.push(header(shortName, { mode: f.mode, mtime: f.mtime, type: "2", link: long.linkpath ? "" : link }));
  }
  parts.push(Buffer.alloc(1024));
  return { archive: gzipSync(Buffer.concat(parts)), count: files.filter((f) => f.type === "file").length };
}
