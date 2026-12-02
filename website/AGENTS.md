<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Lockfiles

This directory has two lockfiles on purpose: `package-lock.json` for the Docker/Heroku image (`Dockerfile` runs `npm install` with a website-only build context) and the root `pnpm-lock.yaml` for CI and the pnpm workspace. Keep both in step. After changing `package.json` here, run `pnpm deps:sync` from the repo root and commit both files. Dependabot PRs are synced by `.github/workflows/dependabot-lockfile-sync.yml`; if that did not run, check out the PR branch and run `pnpm deps:sync` yourself. Do not delete `package-lock.json`.
