/**
 * Exports every table in the database to JSON files.
 * Usage: npx tsx scripts/export-all.ts [outputDir]
 */
import { PrismaClient, Prisma } from "@prisma/client";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const prisma = new PrismaClient();

async function main() {
  const stamp = new Date().toISOString().slice(0, 10);
  const outDir =
    process.argv[2] ?? join(process.cwd(), `data-export-${stamp}`);
  mkdirSync(outDir, { recursive: true });

  const models = [
    "user",
    "account",
    "session",
    "verificationToken",
    "workoutTemplate",
    "templateExercise",
    "exerciseLibrary",
    "workout",
    "workoutExercise",
    "set",
  ] as const;

  const summary: Record<string, number> = {};

  for (const model of models) {
    const delegate = (prisma as unknown as Record<string, { findMany: (args?: object) => Promise<unknown[]> }>)[model];
    // Nest related rows where it makes the dump more usable
    const include: Record<string, { include?: object }> = {};
    if (model === "workout") include.exercises = { include: { sets: true } };
    if (model === "workoutExercise") include.sets = true;
    if (model === "workoutTemplate") include.exercises = true;
    const args = Object.keys(include).length ? { include } : undefined;
    const rows = await delegate.findMany(args);
    summary[model] = rows.length;
    const file = join(outDir, `${model}.json`);
    writeFileSync(file, JSON.stringify(rows, null, 2));
  }

  writeFileSync(
    join(outDir, "_summary.json"),
    JSON.stringify({ exportedAt: new Date().toISOString(), counts: summary }, null, 2)
  );

  console.log(`Exported to ${outDir}:`);
  for (const [model, count] of Object.entries(summary)) {
    console.log(`  ${model}: ${count} rows`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
