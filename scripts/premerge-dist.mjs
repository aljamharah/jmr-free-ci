import { createHash } from 'node:crypto';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sha256 = /^[a-f0-9]{64}$/;
const pathOrder = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export function describeDistChange(before, after, comparison) {
  const rows = inventory => new Map(inventory.files.map(({ path, bytes, sha256 }) =>
    [path, { bytes, sha256: sha256.toLowerCase() }]));
  const original = rows(before);
  const proposed = rows(after);
  const paths = [...comparison.added, ...comparison.removed, ...comparison.modified.map(file => file.path)];
  const changes = paths.sort(pathOrder).map(path => ({
    path, before: original.get(path) ?? null, after: proposed.get(path) ?? null,
  }));
  return {
    beforeCount: comparison.beforeCount,
    afterCount: comparison.afterCount,
    changeSha256: createHash('sha256').update(JSON.stringify(changes)).digest('hex'),
    changes,
  };
}

export function verifyDistChange(report, strict, expected = '') {
  if (strict === 'true' && expected === '') {
    if (report.changes.length) throw Error('Static output changed in strict parity mode');
    return 'identical';
  }
  if (strict !== 'false' || !sha256.test(expected)) {
    throw Error('Invalid parity mode or missing reviewed static difference SHA-256');
  }
  if (report.changes.length === 0 || report.changeSha256 !== expected) {
    throw Error('Static output differs from the reviewed change');
  }
  return 'reviewed-change';
}

async function compareBuiltTrees(baseline, candidate) {
  const before = resolve(baseline);
  const after = resolve(candidate);
  if (before === after) throw Error('Two separate build roots are required');
  const temporary = await mkdtemp(join(tmpdir(), 'jmr-premerge-dist-'));
  try {
    // Both inventories and validation use the pinned baseline tooling.
    // Never use a candidate-provided inventory to qualify its own output.
    const { writeDistInventory } = await import(pathToFileURL(join(before, 'scripts/audit_dist_inventory.mjs')));
    const { compareInventories } = await import(pathToFileURL(join(before, 'scripts/validation/compare-public-dist.mjs')));
    for (const root of [before, after]) {
      if (!(await lstat(join(root, 'dist'))).isDirectory()) throw Error('Build output is not a directory');
    }
    const a = await writeDistInventory(join(before, 'dist'), join(temporary, 'before.json'));
    const b = await writeDistInventory(join(after, 'dist'), join(temporary, 'after.json'));
    return describeDistChange(a, b, compareInventories(a, b));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    const [mode, baseline, candidate, ...extra] = process.argv.slice(2);
    if (!['review', 'verify'].includes(mode) || !baseline || !candidate || extra.length) {
      throw Error('Usage: premerge-dist.mjs review|verify BASELINE_ROOT CANDIDATE_ROOT');
    }
    const report = await compareBuiltTrees(baseline, candidate);
    if (mode === 'review') {
      console.log(JSON.stringify(report, null, 2));
    } else {
      const { STRICT_DIST_PARITY, EXPECTED_DIST_DIFF_SHA256 } = process.env;
      const result = verifyDistChange(report, STRICT_DIST_PARITY, EXPECTED_DIST_DIFF_SHA256);
      console.log('CI01_DIST_GATE mode='+result+' files='+report.afterCount+
        ' changes='+report.changes.length+' sha256='+report.changeSha256);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
