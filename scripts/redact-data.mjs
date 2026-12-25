#!/usr/bin/env node
// Generate titles-only copies of data/*.json for verifier cutover.
// Usage: node scripts/redact-data.mjs [outDir]   (default: data-redacted)
// Refuses to write into data/ itself: cutover is a deliberate manual step
// (see docs/SERVER_VERIFIER.md) after the Worker is live and verified.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const outDir = process.argv[2] || 'data-redacted';
if (path.resolve(outDir) === path.resolve('data')) {
  console.error('Refusing to overwrite data/ directly. Generate elsewhere, review, then cut over manually.');
  process.exit(1);
}

function redactQuestion(q) {
  return {
    id: q.id,
    category: q.category,
    ...(q.lang ? { lang: q.lang } : {}),
    title: q.title,
    ...(q.date ? { date: q.date } : {}),
    ...(typeof q.difficulty === 'number' ? { difficulty: q.difficulty } : {}),
    total: Array.isArray(q.items) ? q.items.length : 0,
    ranks: Array.isArray(q.items) ? q.items.map((it, i) => Number(it.rank) || i + 1) : [],
  };
}

await mkdir(outDir, { recursive: true });
for (const file of ['questions.json', 'questions-en.json', 'daily.json']) {
  const raw = JSON.parse(await readFile(path.join('data', file), 'utf8'));
  const list = Array.isArray(raw) ? raw : Object.values(raw);
  const redacted = list.map(redactQuestion);
  await writeFile(path.join(outDir, file), JSON.stringify(redacted, null, 2) + '\n');
  console.log(`${file}: ${redacted.length} titles, answers removed`);
}
// categories.json contains no answers; copy as-is.
const cats = await readFile(path.join('data', 'categories.json'), 'utf8');
await writeFile(path.join(outDir, 'categories.json'), cats);
console.log('categories.json: copied (no answers)');
