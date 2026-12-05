# FIT — Gym Tracker

Personal workout tracker for GoodLife gym sessions. Multi-user via Google OAuth.

## Quick orientation for AI agents
Read this whole file first, then `AGENTS.md` (Next 16 agent rules) if you touch app code.

**Golden rules:**
- NEVER edit generated files: `prisma/seed.ts` output lives in the DB; `prisma/dev.db` is local-only junk.
- DB schema changes: edit `prisma/schema.prisma` → `npx prisma generate` → `npx prisma db push` (local). Prod schema is applied automatically by `scripts/db-push.mjs` on Vercel production builds — it's additive-only (`prisma db push` refuses data loss) and intentionally fails the build on errors.
- Server actions live ONLY in `lib/actions.ts` (~26 exports). New mutation → add an action there, call from a client component.
- Anthropic AI generation: 3 call sites in `lib/actions.ts` (`claude-opus-4-7`/`4-6`); users get 3 generations/month (`MONTHLY_AI_LIMIT`); SDK is 1.x.
- Route protection lives in `proxy.ts` (Next 16 renamed from middleware.ts) — it checks the auth cookie DIRECTLY, never `auth()` inside proxy (causes redirect loops).
- This is a Next.js 16 repo — APIs/conventions differ from training data. Read `node_modules/next/dist/docs/` before writing code (see `AGENTS.md`).
- Deploy: `main` → auto-deploy on Vercel (`fit2x` project) + separate EC2 pipeline (`.github/workflows/deploy-ec2.yml`). Don't push untested majors to `main` — use a branch + preview deploy first.

## Stack
- Next.js 16 App Router + TypeScript (Turbopack default bundler)
- Tailwind CSS (dark-only, no toggle — CSS vars in `app/globals.css`)
- shadcn/ui components (manually created, no CLI)
- Prisma ORM + **Neon PostgreSQL** (production)
- NextAuth v5 (next-auth@beta) + @auth/prisma-adapter + Google provider
- recharts for progress graphs

## User
- Name: Lav, 34M, 73kg, Body Recomp, GoodLife gym
- Encouraging UI, prominent streak display

## Key commands
```bash
npm run dev          # local dev server
npm run build        # prisma generate && db-push + plan sync (Vercel prod only) && next build
npm run db:seed      # re-seed templates
npm run db:studio    # Prisma Studio
```

## Deployment
- **Production URL:** https://fit2x.vercel.app
- **Vercel project:** `fit2x` (under lbagga2xs-projects team) — GitHub-linked, auto-deploys on push
- **NOT** the `fit` project (that's a stale manual deploy — ignore it)
- Secondary pipeline: `.github/workflows/deploy-ec2.yml` builds the Dockerfile and deploys to EC2 on pushes to `main` (paths-ignore `plans/**`); `.github/workflows/db-backup.yml` runs weekly DB backups.
- Deploy manually: `npx vercel link --project fit2x --yes && npx vercel deploy --prod`
- Env vars are on the `fit2x` project (Production): `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `DATABASE_URL`, `DIRECT_URL`, `NEXTAUTH_URL`
- When adding env vars via CLI use `printf '%s' 'value' | npx vercel env add VAR production --yes` (NOT echo — echo adds a trailing newline that corrupts the value)

## File map
```
 prisma/
   schema.prisma        — Models: User, Account, Session, WorkoutTemplate,
                          TemplateExercise, ExerciseLibrary, Workout,
                          WorkoutExercise, Set
   seed.ts              — 4 templates + 17 exercises in ExerciseLibrary
 auth.ts                — NextAuth config (Google provider + PrismaAdapter)
 proxy.ts               — Route protection (checks session cookie directly,
                           NOT auth() — avoids redirect loops)
 lib/
   prisma.ts            — Prisma client singleton
   actions.ts           — ALL server actions (~26; incl. Anthropic AI generation, 3/mo limit)
   metrics.ts           — prom-client registry (http counters, workouts started/completed, sets logged)
   utils.ts             — cn(), formatDate(), toLocalDateStr(), getStreakMessage()
 app/
   page.tsx             — Dashboard (streak, template selector, recent workouts)
   login/page.tsx       — Google sign-in page
   workout/[id]/        — Active workout logger
   history/             — All completed workouts
   history/[id]/        — Single workout detail
   progress/            — Exercise progress list
   progress/[name]/     — Exercise chart (LineChart + BarChart via recharts)
   templates/new/       — Create custom workout template
   api/auth/[...nextauth]/route.ts  — NextAuth handler
   api/export/route.ts  — CSV export of user data
   api/metrics/route.ts — Prometheus scrape endpoint (bearer-token protected)
 components/
   active-workout-client.tsx   — Client set logger (pre-fills from last session)
   template-selector.tsx       — Bottom sheet for picking/deleting templates
   streak-card.tsx             — Streak display
   exercise-combobox.tsx       — Searchable exercise picker (from ExerciseLibrary)
   exercise-chart.tsx          — recharts line+bar chart
   exercise-guide-modal.tsx    — Exercise guide (only next/image user)
   create-template-form.tsx    — Form to create custom templates
   ai-workout-generator.tsx    — Anthropic-powered workout ideas
   unit-toggle.tsx             — lb/kg display toggle
   ui/                         — button, card, input, checkbox, dialog, badge, sheet, action-sheet
 scripts/
   db-push.mjs         — Additive prod schema push (no-op outside Vercel prod)
   sync-plans.ts       — Sync plans/*.json → DB templates (no-op outside Vercel prod)
 plans/                — Workout plans as code (JSON → template names)
```

## Architecture notes
- `getCurrentUserId()` in actions.ts — reads session via auth(), redirects to /login if missing
- `startWorkout()` — pre-fills weight/reps from last completed sets per exercise name
- Streak walks backward from today; skips today if no workout yet (mid-day check)
- Templates: seeded "GoodLife Plans" (no delete) vs user-created "My Workouts" (deletable)
- ExerciseLibrary table ensures canonical exercise names (no typos across sessions)
- proxy.ts (Next 16: renamed from middleware.ts) checks `authjs.session-token` / `__Secure-authjs.session-token` cookie directly
  (using auth() wrapper causes ERR_TOO_MANY_REDIRECTS)
- All pages are `force-dynamic` — data is user-specific

## Database (Neon PostgreSQL)
- Pool URL → `DATABASE_URL` (for queries via pgBouncer)
- Direct URL → `DIRECT_URL` (for migrations)
- schema.prisma uses both: `url = env("DATABASE_URL")`, `directUrl = env("DIRECT_URL")`
- When seeding: delete TemplateExercise before WorkoutTemplate (FK constraint on PostgreSQL)

## Google OAuth
- Google Cloud project: `fit2x-492412`
- Consent screen: External, Testing mode, test user: lbagga.dev@gmail.com
- Authorized redirect URI: `https://fit2x.vercel.app/api/auth/callback/google`
- auth.ts reads `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET` explicitly via process.env
- NEXTAUTH_URL=https://fit2x.vercel.app is set on Vercel
