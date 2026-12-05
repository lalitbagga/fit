<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

---

# FIT — Gym Tracker (project context for AI agents)

Personal workout tracker. Full details in `CLAUDE.md` — read it too. This section is the fast path; the blocks above are managed by Next.js and must stay intact.

## What this is
Next.js 16 App Router + TypeScript gym tracker for one user's GoodLife sessions. Multi-user via Google OAuth (NextAuth v5). Prisma + Neon PostgreSQL. Deployed at https://fit2x.vercel.app (Vercel project `fit2x`, auto-deploys `main`; a secondary Docker→EC2 pipeline also exists in `.github/workflows/`).

## Where things live
- `app/` — routes. All pages are server components + `force-dynamic`; params/searchParams are async (await the Promises).
- `lib/actions.ts` — ALL server actions (~26). New mutations go here, not in components. Includes the Anthropic AI workout generator (3 calls, `claude-opus-4-7`/`4-6`, 3 generations/user/month).
- `lib/metrics.ts` + `app/api/metrics/route.ts` — Prometheus metrics (bearer-token protected).
- `components/` — client UI; `components/ui/` are hand-rolled shadcn-style primitives (no CLI).
- `prisma/schema.prisma` — schema; `prisma/dev.db` is local dev junk (ignore). `scripts/db-push.mjs` applies additive schema changes on Vercel prod builds only; `scripts/sync-plans.ts` syncs `plans/*.json` templates on prod builds only. Both are no-ops locally.
- `proxy.ts` — auth gate (Next 16 renamed `middleware.ts` → `proxy.ts`; Node.js runtime only). It reads the auth cookie directly — never call `auth()` inside it (redirect loops).

## Hard rules
- Next 16: `next lint` is gone — lint with `npm run lint` (flat config `eslint.config.mjs`). Don't reintroduce the `eslint` key in next.config.
- `npm run build` chains `prisma generate` + db-push/plan-sync scripts; run `npx next build` directly for quick local verification.
- Schema changes are additive-only in prod (db-push refuses data loss and fails the build on purpose). Local: `npx prisma generate && npx prisma db push`.
- Don't push untested majors straight to `main` (it auto-deploys to production). Branch + Vercel preview first.

