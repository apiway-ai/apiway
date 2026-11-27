# Apiway CLI

Deploy any project to Apiway in one command: a web address, its own Postgres database, secrets, logs and a preview.

```bash
npx -y @apiway/cli deploy
```

The first run asks you to sign in (`npx -y @apiway/cli login` opens the browser), creates the app, uploads the folder and
prints the preview link. Works with Next.js, a Vite or static build, a Node server, or any project with a Dockerfile.
Built for AI agents in a terminal (Claude Code, Codex, Cursor) as much as for people. Keep `-y`: without it npx asks
«Ok to proceed?» on the first run and an agent's shell waits for ever.

No account yet? `npx -y @apiway/cli deploy --anonymous` puts it online at once and prints a link to claim it; an app
nobody claims in 7 days is deleted.

## Commands

| Command | What it does |
| --- | --- |
| `apiway login` | Sign in in the browser. Tokens go to `~/.apiway/credentials.json` (0600). |
| `apiway deploy` | Upload this folder and update the preview. `--publish` · `--name` · `--dir` · `--json` |
| `apiway status` | The app's versions and addresses. |
| `apiway open` | Open the preview. |
| `apiway logs` | The running app's log. `--published` · `--lines N` |
| `apiway env set KEY=VALUE` | Save secrets. Never write keys in code: the upload stops if it finds one. |
| `apiway env push [.env]` | Save every key of a `.env` file as secrets (`.env` itself is never uploaded). |
| `apiway login --no-browser` | No browser here (SSH, sandbox): a link to open anywhere, then `login --finish "<address>"`. |
| `apiway screenshot /page` | A PNG of a preview page as the owner sees it (the preview is private). `--mode mobile` |
| `apiway wake` · `apiway status` | Wake a sleeping preview · versions and addresses. |
| `apiway token` | A token for `APIWAY_TOKEN` (CI). Valid 30 days. |
| `apiway logout` | End the sign-in. |

Without a Dockerfile Apiway builds Next.js, Vite/static, a Node server, Go (`go.mod`), Python (a `Procfile` web line)
or a plain `index.html`. A monorepo: `deploy --app apps/web`. Public variables (`NEXT_PUBLIC_*`, `VITE_*`…) saved with
`env set` reach the build.

Before the upload the CLI warns when the server listens on a fixed port instead of `$PORT` (3000), and names the keys
of a `.env` file that the app will not get until they are saved as secrets. A sandbox that cannot reach the storage
host uploads through apiway.ai instead, with no extra step.

Exit codes: `0` done · `1` failed (the build log is printed) · `2` a paid plan is needed — the message is for the owner,
with the price and the link · `3` the owner must confirm the version in Apiway.

The app's slug is kept in `apiway.json` — commit it. `node_modules`, `.next`, `.git`, `.data` and `.env*` are never
uploaded. `APIWAY_URL` points the CLI at another Apiway address.

## For AGENTS.md

```
Deploy: npx -y @apiway/cli deploy (preview), npx -y @apiway/cli deploy --publish (live).
The app's own Postgres is DATABASE_URL; secrets: npx -y @apiway/cli env set KEY=value.
```

Needs Node.js 20+. A newer version is announced after a deploy: `npx -y @apiway/cli@latest deploy`.

Docs: https://apiway.ai/docs/app-factory/deploy-with-cli · License: MIT
