# Apiway

Hosting for apps built by AI agents. Any project goes online in one command — an address, its own Postgres database,
secrets, logs and a preview, then publishing and your own domain.

```bash
npx -y @apiway/cli deploy
```

No account yet? `npx -y @apiway/cli deploy --anonymous` puts it online at once and prints a link to claim it.

Works with Next.js, Vite or any static build, Node, Go, Python (Procfile) or any project with a Dockerfile, and with
monorepos (`--app apps/web`). Built for agents in a terminal — Claude Code, Codex, Cursor — as much as for people.

## What is here

| Folder | What it is |
| --- | --- |
| [`packages/cli`](packages/cli) | `@apiway/cli` — the deploy CLI ([npm](https://www.npmjs.com/package/@apiway/cli)) |

The Apiway plugin for Claude Code and Codex lives in [apiway-ai/apiway-plugins](https://github.com/apiway-ai/apiway-plugins).

## For your AGENTS.md

```
Deploy: npx -y @apiway/cli deploy (preview), npx -y @apiway/cli deploy --publish (live).
The app's own Postgres is DATABASE_URL; secrets: npx -y @apiway/cli env set KEY=value.
```

Docs: https://apiway.ai/docs/app-factory/deploy-with-cli · License: MIT
