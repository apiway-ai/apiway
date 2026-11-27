#!/usr/bin/env node
// Checked before anything loads: on an old Node the CLI would fail with an error that names nothing useful.
const major = Number(process.versions.node.split(".")[0]);
if (major < 20) {
  console.error(`apiway: Node.js 20 or newer is needed (this is ${process.versions.node}). Install it from https://nodejs.org and run the command again.`);
  process.exit(1);
}

const { main } = await import("../src/cli.mjs");
main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (err) => {
    console.error(`apiway: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
