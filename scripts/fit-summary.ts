/**
 * Read-only fitness digest for Lalit (lbagga.dev@gmail.com).
 *
 *   npx tsx scripts/fit-summary.ts [--days 14] [--out PATH]
 *
 * Queries ONLY this user's workouts/sets and the current 4-day rotation
 * templates. No writes, no Account/Session/token tables, no other users.
 * Prints a Markdown digest to stdout (optionally also writes it to --out).
 * Safe for Hermes cron: the script collects, the agent only summarizes.
 */
import { writeFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

const EMAIL = "lbagga.dev@gmail.com";
const PLAN_SUFFIX = "(Dec-2026)"; // the live 4-day rotation templates

const args = process.argv.slice(2);
const daysIdx = args.indexOf("--days");
const days = daysIdx >= 0 ? Number(args[daysIdx + 1]) : 14;
if (!Number.isInteger(days) || days < 1 || days > 365) {
  console.error("--days must be an integer 1-365");
  process.exit(1);
}
const outIdx = args.indexOf("--out");
const outPath = outIdx >= 0 ? args[outIdx + 1] : undefined;

const prisma = new PrismaClient();
const fmtDate = (d: Date) => d.toISOString().slice(0, 10);

function setSummary(sets: { weight: number | null; reps: number | null; duration: number | null; completed: boolean }[]) {
  const done = sets.filter((s) => s.completed);
  if (!done.length) return "no completed sets";
  const parts = done.map((s) => {
    if (s.duration) return `${s.duration}s`;
    return `${s.weight ?? "?"}×${s.reps ?? "?"}`;
  });
  return parts.join(", ");
}

async function main() {
  const user = await prisma.user.findUnique({ where: { email: EMAIL }, select: { id: true, name: true, weight: true } });
  if (!user) throw new Error(`User not found: ${EMAIL}`);

  const rotation = await prisma.workoutTemplate.findMany({
    where: { name: { endsWith: PLAN_SUFFIX } },
    orderBy: { order: "asc" },
    include: { exercises: { orderBy: { order: "asc" } } },
  });
  const rotationNames = rotation.map((t) => t.name);

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const workouts = await prisma.workout.findMany({
    where: { userId: user.id, OR: [{ completedAt: { gte: since } }, { completedAt: null, createdAt: { gte: since } }] },
    orderBy: [{ completedAt: "desc" }, { createdAt: "desc" }],
    include: {
      template: { select: { name: true } },
      exercises: { orderBy: { order: "asc" }, include: { sets: { orderBy: { setNumber: "asc" } } } },
    },
  });

  // Next in rotation: the template after the most recent rotation workout (any time).
  // Deleted templates keep their label in templateName, so check both fields.
  const recent = await prisma.workout.findMany({
    where: { userId: user.id },
    orderBy: [{ completedAt: "desc" }, { createdAt: "desc" }],
    take: 50,
    select: { template: { select: { name: true } }, templateName: true },
  });
  const lastRotation = recent.find((w) => rotationNames.includes(w.template?.name ?? w.templateName ?? ""));
  const lastName = lastRotation ? (lastRotation.template?.name ?? lastRotation.templateName ?? null) : null;
  const lastIdx = lastName ? rotationNames.indexOf(lastName) : -1;
  const next = rotation.length ? rotation[(lastIdx + 1) % rotation.length] : null;

  const lines: string[] = [];
  lines.push(`# Fit digest — ${user.name ?? EMAIL} (${days} days)`);
  lines.push(`Generated ${new Date().toISOString()} · window since ${fmtDate(since)} · weight on file: ${user.weight} kg`);
  lines.push("");

  lines.push("## Sessions");
  if (!workouts.length) {
    lines.push("- No workouts logged in this window.");
  } else {
    for (const w of workouts) {
      const when = w.completedAt ?? w.createdAt;
      const label = w.template?.name ?? w.templateName ?? "Unlabelled";
      const allSets = w.exercises.flatMap((e) => e.sets);
      const done = allSets.filter((s) => s.completed).length;
      const pct = allSets.length ? Math.round((done / allSets.length) * 100) : 0;
      lines.push(`- **${fmtDate(when)}** — ${label} (${done}/${allSets.length} sets completed, ${pct}%)`);
      for (const e of w.exercises) {
        lines.push(`  - ${e.name}: ${setSummary(e.sets)}`);
      }
    }
  }
  lines.push("");

  // Per-exercise rollup across the window.
  const byExercise = new Map<string, { sessions: Set<string>; doneSets: number; totalSets: number; best: { weight: number | null; reps: number | null } | null }>();
  for (const w of workouts) {
    for (const e of w.exercises) {
      const entry = byExercise.get(e.name) ?? { sessions: new Set<string>(), doneSets: 0, totalSets: 0, best: null as { weight: number | null; reps: number | null } | null };
      entry.sessions.add(w.id);
      for (const s of e.sets) {
        entry.totalSets++;
        if (s.completed) {
          entry.doneSets++;
          if (!entry.best || (s.weight ?? -1) > (entry.best.weight ?? -1) || ((s.weight ?? -1) === (entry.best.weight ?? -1) && (s.reps ?? -1) > (entry.best.reps ?? -1))) {
            entry.best = { weight: s.weight, reps: s.reps };
          }
        }
      }
      byExercise.set(e.name, entry);
    }
  }
  if (byExercise.size) {
    lines.push("## Per-exercise (window)");
    for (const [name, e] of [...byExercise.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`- ${name}: ${e.sessions.size} session(s), ${e.doneSets}/${e.totalSets} sets, best ${e.best ? `${e.best.weight ?? "—"}×${e.best.reps ?? "—"}` : "—"}`);
    }
    lines.push("");
  }

  const cardioCore = workouts.filter((w) => w.exercises.some((e) => /treadmill|plank|crunch|core/i.test(e.name)));
  lines.push(`## Cardio / core`);
  lines.push(`- ${cardioCore.length} of ${workouts.length} session(s) included treadmill, plank, crunch or core work.`);
  lines.push("");

  lines.push("## Current rotation");
  for (const t of rotation) {
    lines.push(`- ${t.emoji} ${t.name} (order ${t.order})`);
    for (const e of t.exercises) {
      lines.push(`  - ${e.name} ${e.sets}×${e.repsTarget}${e.notes ? ` — ${e.notes}` : ""}`);
    }
  }
  if (next) lines.push(`\n**Suggested next session:** ${next.emoji} ${next.name} (after last rotation workout: ${lastName ?? "none"}).`);
  lines.push("");

  const digest = lines.join("\n");
  if (outPath) writeFileSync(outPath, digest);
  console.log(digest);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
