// Fails unless a directory holds exactly one blob report of every shard of one
// split (`blob-<index>-<count>.json`, Vitest's default name).
//
// `vitest --merge-reports` merges whatever it finds: with a report missing it
// still succeeds as long as the remaining tests reach the coverage thresholds.
//
// Usage: node check-test-shards.mjs <directory>

import { existsSync, readdirSync } from "node:fs";

const directory = process.argv[2];
if (directory === undefined) {
  console.error("usage: node check-test-shards.mjs <directory>");
  process.exit(2);
}

function findProblems(files) {
  if (files.length === 0) {
    return [`no shard report in ${directory}`];
  }
  const problems = [];
  const shards = [];
  for (const file of files) {
    const match = /^blob-(\d+)-(\d+)\.json$/.exec(file);
    if (match === null) {
      problems.push(`unexpected file: ${file}`);
    } else {
      shards.push({ index: Number(match[1]), count: Number(match[2]) });
    }
  }
  const counts = new Set(shards.map(({ count }) => count));
  if (counts.size > 1) {
    return [...problems, `reports of different shard counts: ${[...counts].join(", ")}`];
  }
  for (const count of counts) {
    const found = new Set(shards.map(({ index }) => index));
    for (let index = 1; index <= count; index += 1) {
      if (!found.delete(index)) {
        problems.push(`missing shard ${index}/${count}`);
      }
    }
    problems.push(...[...found].map((index) => `unexpected shard ${index}/${count}`));
  }
  return problems;
}

const problems = findProblems(existsSync(directory) ? readdirSync(directory) : []);
for (const problem of problems) {
  console.error(`error: ${problem}`);
}
if (problems.length > 0) {
  process.exitCode = 1;
}
