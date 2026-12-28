/**
 * Read-only fitness digest for Lalit (lbagga.dev@gmail.com).
 *
 *   npx tsx scripts/fit-summary.ts [--days 14] [--out PATH]
 *
 * Queries ONLY this user's workouts/sets and the current 4-day rotation
 * templates. No writes, no Account/Session/token tables, no other users.
 *
 * Decision-first output: the script computes the next session's prescription
 * per exercise (last logged session vs. the plan's own progression trigger
 * parsed from template notes, e.g. "4x10 → 70"), dropped sets, rotation
 * adherence and cardio gaps. The Hermes agent should relay this, not
 * re-derive weights from raw set tables.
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
const shortDate = (d: Date) => {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[d.getUTCMonth()]} ${d.getUTCDate()}`;
};
const dayMs = 24 * 60 * 60 * 1000;

type SetRow = { weight: number | null; reps: number | null; duration: number | null; completed: boolean };
type TE = { name: string; sets: number; repsTarget: string; notes: string | null };

function parseTarget(repsTarget: string): { lo: number; hi: number; timed: boolean } | null {
  const m = repsTarget.match(/^(\d+)(?:\s*-\s*(\d+))?\s*(.*)$/);
  if (!m) return null;
  return { lo: Number(m[1]), hi: Number(m[2] ?? m[1]), timed: /min|\bs\b/.test(m[3]) || /^\d+\s*s$/i.test(repsTarget) };
}

/** Progression trigger from plan notes: "4x10 → 70", "3x12 → 55", "at 10 → 80". */
function parseTrigger(notes: string | null): { topReps: number; nextWeight: number } | null {
  if (!notes) return null;
  let m = notes.match(/(\d+)\s*x\s*(\d+)\s*→\s*([\d.]+)/);
  if (m) return { topReps: Number(m[2]), nextWeight: Number(m[3]) };
  m = notes.match(/\bat\s+(\d+)\s*→\s*([\d.]+)/);
  if (m) return { topReps: Number(m[1]), nextWeight: Number(m[2]) };
  return null;
}

function jump(weight: number): number {
  return weight < 100 ? 5 : weight < 200 ? 10 : 20;
}

const fmtSets = (sets: SetRow[]) =>
  sets
    .map((s) => (s.duration ? `${s.duration}s` : s.weight == null ? `${s.reps ?? "?"} reps` : `${s.weight}×${s.reps ?? "?"}`))
    .join(", ");

async function main() {
  const user = await prisma.user.findUnique({ where: { email: EMAIL }, select: { id: true, name: true, weight: true } });
  if (!user) throw new Error(`User not found: ${EMAIL}`);

  const rotation = await prisma.workoutTemplate.findMany({
    where: { name: { endsWith: PLAN_SUFFIX } },
    orderBy: { order: "asc" },
    include: { exercises: { orderBy: { order: "asc" } } },
  });
  const rotationNames = rotation.map((t) => t.name);

  const since = new Date(Date.now() - days * dayMs);
  const includeWorkouts = {
    template: { select: { name: true } },
    exercises: { orderBy: { order: "asc" as const }, include: { sets: { orderBy: { setNumber: "asc" as const } } } },
  };
  const workouts = await prisma.workout.findMany({
    where: { userId: user.id, OR: [{ completedAt: { gte: since } }, { completedAt: null, createdAt: { gte: since } }] },
    orderBy: [{ completedAt: "desc" }, { createdAt: "desc" }],
    include: includeWorkouts,
  });

  // All history (bounded) for last-session lookups, rotation pointer, last cardio.
  const history = await prisma.workout.findMany({
    where: { userId: user.id },
    orderBy: [{ completedAt: "desc" }, { createdAt: "desc" }],
    take: 200,
    include: includeWorkouts,
  });

  const lastRotation = history.find((w) => rotationNames.includes(w.template?.name ?? w.templateName ?? ""));
  const lastName = lastRotation ? (lastRotation.template?.name ?? lastRotation.templateName ?? null) : null;
  const lastIdx = lastName ? rotationNames.indexOf(lastName) : -1;
  const next = rotation.length ? rotation[(lastIdx + 1) % rotation.length] : null;
  const lastWorkoutDate = history[0] ? (history[0].completedAt ?? history[0].createdAt) : null;
  const daysSinceLast = lastWorkoutDate ? Math.floor((Date.now() - lastWorkoutDate.getTime()) / dayMs) : null;

  const lastSessionFor = (name: string) => {
    for (const w of history) {
      const e = w.exercises.find((x) => x.name === name) ?? w.exercises.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (e) {
        const done = e.sets.filter((s) => s.completed);
        if (done.length) return { date: w.completedAt ?? w.createdAt, sets: done };
      }
    }
    return null;
  };

  const cardioRe = /treadmill|plank|crunch/i;
  const cardioInWindow = workouts.filter((w) => w.exercises.some((e) => cardioRe.test(e.name) && e.sets.some((s) => s.completed))).length;
  const lastCardio = history.find((w) => w.exercises.some((e) => cardioRe.test(e.name) && e.sets.some((s) => s.completed)));
  const treadmillEver = history.some((w) => w.exercises.some((e) => /treadmill/i.test(e.name) && e.sets.some((s) => s.completed)));

  // ── Decision engine: prescription for one template exercise ──────────────
  type Decision = { verdict: "INCREASE" | "HOLD" | "BACK OFF" | "RE-TEST" | "FOLLOW PLAN"; line: string };
  function decide(te: TE): Decision {
    const target = parseTarget(te.repsTarget);
    const trigger = parseTrigger(te.notes);
    const top = trigger?.topReps ?? target?.hi;
    const last = lastSessionFor(te.name);

    if (!target || target.timed) {
      const never = !last;
      const note = te.notes && te.notes.length <= 130 ? te.notes : te.notes?.split(".")[0];
      return {
        verdict: never ? "RE-TEST" : "FOLLOW PLAN",
        line: `${te.name} — ${te.repsTarget}${note ? ` · ${note}` : ""}${last ? ` (last ${shortDate(last.date)})` : never ? " · never logged" : ""}`,
      };
    }

    if (!last) {
      return { verdict: "RE-TEST", line: `${te.name} — no history. Follow plan note: ${te.notes ?? `${te.sets}×${te.repsTarget}`}` };
    }
    const ageDays = Math.floor((Date.now() - last.date.getTime()) / dayMs);
    const weighted = last.sets.filter((s) => s.weight != null && s.weight > 0 && s.reps != null);
    const stale = ageDays > 45;
    const staleNote = stale ? ` (stale — last ${shortDate(last.date)}, ${ageDays} days ago)` : "";

    if (!weighted.length) {
      return { verdict: "FOLLOW PLAN", line: `${te.name} — ${te.sets}×${te.repsTarget}${staleNote}. Last ${shortDate(last.date)}: ${fmtSets(last.sets)}` };
    }

    // Single-value targets (e.g. "12") are an aim, not a hard floor: a set at
    // lo-2 still counts as reaching the anchor weight, else every
    // "push to 12" exercise would wrongly read as "too heavy".
    const bottom = target.lo === target.hi ? Math.max(1, target.lo - 2) : target.lo;
    const aim = target.lo === target.hi ? `${target.lo} reps` : `${target.lo}-${target.hi} reps`;
    // Anchor: heaviest weight that reached the bottom of the range last time.
    const reaching = weighted.filter((s) => (s.reps ?? 0) >= bottom);
    const anchor = reaching.length ? Math.max(...reaching.map((s) => s.weight!)) : null;
    if (anchor == null) {
      // Nothing reached the bottom of the range: back off one jump from the heaviest attempt.
      const heaviest = Math.max(...weighted.map((s) => s.weight!));
      const bestReps = Math.max(...weighted.map((s) => s.reps ?? 0));
      return {
        verdict: "BACK OFF",
        line: `${te.name} — ${heaviest - jump(heaviest)} × ${te.sets} sets, aim ${aim}. Last ${shortDate(last.date)}: only ${bestReps} reps at ${heaviest} — too heavy${staleNote}.`,
      };
    }
    const atAnchor = weighted.filter((s) => s.weight === anchor);
    const worst = Math.min(...atAnchor.map((s) => s.reps!));
    const best = Math.max(...atAnchor.map((s) => s.reps!));
    const heavierMiss = weighted.filter((s) => s.weight! > anchor && (s.reps ?? 99) < bottom);
    const earned = top != null && worst >= top && atAnchor.length >= te.sets;
    const repsAt = worst === best ? `${anchor}×${worst}` : `${anchor}×${worst}-${best}`;

    if (earned) {
      const nextWeight = trigger?.nextWeight ?? anchor + jump(anchor);
      return {
        verdict: "INCREASE",
        line: `${te.name} — ${nextWeight} × ${te.sets} sets, aim ${aim}. INCREASE EARNED: last ${shortDate(last.date)} ${repsAt} on ${atAnchor.length} sets (top of range hit)${staleNote}.`,
      };
    }
    const need = top != null ? top : target.hi;
    const missNote = heavierMiss.length ? ` Heavier ${heavierMiss[0].weight} only got ${heavierMiss[0].reps} reps — not yet.` : "";
    return {
      verdict: "HOLD",
      line: `${te.name} — ${anchor} × ${te.sets} sets, aim ${aim}. HOLD: last ${shortDate(last.date)} ${repsAt} (${atAnchor.length} set${atAnchor.length === 1 ? "" : "s"}) — need ${need} on every set before ${trigger?.nextWeight ?? anchor + jump(anchor)}.${missNote}${staleNote}`,
    };
  }

  const lines: string[] = [];
  lines.push(`# Fit digest — ${user.name ?? EMAIL} (${days} days)`);
  lines.push(`Generated ${new Date().toISOString()} · window since ${fmtDate(since)} · weight on file: ${user.weight} kg · last session: ${lastWorkoutDate ? `${shortDate(lastWorkoutDate)} (${daysSinceLast} days ago)` : "none"}`);
  lines.push("");

  if (!workouts.length) {
    lines.push("## Verdict");
    lines.push(`- No workouts logged in the last ${days} days.`);
    if (next) lines.push(`- Next in rotation: ${next.emoji} ${next.name}.`);
    const digest = lines.join("\n");
    if (outPath) writeFileSync(outPath, digest);
    console.log(digest);
    return;
  }

  const targetSessions = Math.round((days / 7) * 2);
  const onRotation = workouts.filter((w) => rotationNames.includes(w.template?.name ?? w.templateName ?? "")).length;

  lines.push("## Verdict");
  lines.push(`- ${workouts.length} session(s) in ${days} days (target ${targetSessions} — 2/week, rest day between).`);
  if (rotation.length) {
    lines.push(
      onRotation === workouts.length
        ? `- All ${workouts.length} on the Dec-2026 rotation.`
        : `- Only ${onRotation}/${workouts.length} on the Dec-2026 rotation — still using superseded plans. ${lastName ? `Last rotation session: ${lastName}.` : "No Dec-2026 rotation session logged yet — start at Day 1."}`,
    );
  }
  lines.push(
    `- Cardio/core: ${cardioInWindow}/${workouts.length} sessions this window. ${treadmillEver ? "" : "Treadmill finisher has never been logged. "}${
      lastCardio ? `Last cardio/core: ${shortDate(lastCardio.completedAt ?? lastCardio.createdAt)}.` : "No cardio/core ever logged."
    }`,
  );
  lines.push("");

  if (next) {
    lines.push(`## Next session — ${next.emoji} ${next.name} (rest day between sessions)`);
    for (const te of next.exercises as unknown as TE[]) {
      lines.push(`- ${decide(te).line}`);
    }
    lines.push("");
  }

  // Increases earned on other rotation days.
  const ready: string[] = [];
  for (const t of rotation) {
    if (t.id === next?.id) continue;
    for (const te of t.exercises as unknown as TE[]) {
      const d = decide(te);
      if (d.verdict === "INCREASE") ready.push(`- ${t.name}: ${d.line}`);
    }
  }
  if (ready.length) {
    lines.push("## Ready to increase when that day comes");
    lines.push(...ready);
    lines.push("");
  }

  lines.push(`## What happened (${days} days)`);
  for (const w of workouts) {
    const when = w.completedAt ?? w.createdAt;
    const label = w.template?.name ?? w.templateName ?? "Unlabelled";
    const allSets = w.exercises.flatMap((e) => e.sets);
    const done = allSets.filter((s) => s.completed).length;
    const pct = allSets.length ? Math.round((done / allSets.length) * 100) : 0;
    const dropped = w.exercises
      .filter((e) => e.sets.some((s) => !s.completed))
      .map((e) => `${e.name} ${e.sets.filter((s) => s.completed).length}/${e.sets.length}`);
    lines.push(`- **${shortDate(when)}** — ${label}: ${done}/${allSets.length} sets (${pct}%)${dropped.length ? ` — dropped: ${dropped.join(", ")}` : ""}`);
  }
  lines.push("");
  if (rotation.length) {
    lines.push(`Rotation: ${rotation.map((t) => `${t.emoji} ${t.name.replace(/ \(Dec-2026\)$/, "")}`).join(" → ")} (rest day between).`);
  }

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
