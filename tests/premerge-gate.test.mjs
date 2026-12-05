import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { describeDistChange, verifyDistChange } from '../scripts/premerge-dist.mjs';

const yaml = readFileSync(new URL('../.github/workflows/private-pr-premerge-gate.yml', import.meta.url), 'utf8');
const [pin, recheck] = [...yaml.matchAll(/node --input-type=module <<'NODE'\n([\s\S]*?)\n          NODE/g)]
  .map(match => match[1]);
const base = 'a'.repeat(40), head = 'b'.repeat(40), newer = 'c'.repeat(40);
const branch = 'fixtures/reviewed';
const refs = ({ main=base, headBranch=head, pull=head }={}) =>
  [main+'\trefs/heads/main',headBranch+'\trefs/heads/'+branch,pull+'\trefs/pull/42/head'].join('\n');

function runRefGuard(source, fixture, overrides={}) {
  const dir = mkdtempSync(join(tmpdir(), 'jmr-premerge-guard-'));
  try {
    const output = join(dir,'output');
    const summary = join(dir,'summary');
    writeFileSync(join(dir,'git'), '#!/bin/sh\nprintf "%s\\n" "$FIXTURE_REFS"\n', {mode:0o700});
    const run = spawnSync(process.execPath, ['--input-type=module','-e',source], {
      encoding:'utf8', timeout:5000, env:{
        PATH:dir+':'+process.env.PATH,
        FIXTURE_REFS:fixture,
        PRIVATE_PR_NUMBER:'42', EXPECTED_HEAD_BRANCH:branch,
        EXPECTED_BASE_SHA:base, EXPECTED_HEAD_SHA:head,
        BASE_SHA:base, HEAD_SHA:head, MERGE_TREE:'d'.repeat(40),
        EXPECTED_DIST_DIFF_SHA256:'', STRICT_DIST_PARITY:'true',
        PRIVATE_REPO_READ_TOKEN:'synthetic-fixture-token',
        GITHUB_OUTPUT:output, GITHUB_STEP_SUMMARY:summary,
        ...overrides,
      },
    });
    if (run.error) throw run.error;
    return { status:run.status, stdout:run.stdout };
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}

test('premerge checks both reviewed revisions before granting a private checkout',()=>{
  assert.equal(runRefGuard(pin, refs()).status,0);
  for (const fixture of [refs({main:newer}), refs({headBranch:newer}), refs({pull:newer})]) {
    assert.notEqual(runRefGuard(pin, fixture).status,0);
  }
  assert.notEqual(runRefGuard(pin, refs(), { EXPECTED_BASE_SHA:'' }).status,0);
  assert.notEqual(runRefGuard(pin, refs(), { STRICT_DIST_PARITY:'false' }).status,0);
});

test('premerge rejects base or head drift after the isolated test',()=>{
  assert.equal(runRefGuard(recheck, refs()).status,0);
  for (const fixture of [refs({main:newer}), refs({headBranch:newer}), refs({pull:newer})]) {
    const result = runRefGuard(recheck, fixture);
    assert.notEqual(result.status,0);
    assert.doesNotMatch(result.stdout, /PREMERGE_GATE_OK/);
  }
});

const row = (path, sha, bytes=7) => ({path, bytes, sha256:sha.repeat(64)});
const before = { files:[row('changed.html','a'),row('removed.html','b'),row('same.css','c')] };
const after = { files:[row('same.css','c'),row('added.html','d'),row('changed.html','e')] };
const diff = { beforeCount:3, afterCount:3, added:['added.html'], removed:['removed.html'], modified:[{path:'changed.html'}] };
const reviewed = describeDistChange(before,after,diff);

test('strict parity refuses a changed dist and approves identical output',()=>{
  assert.throws(()=>verifyDistChange(reviewed,'true'), /changed in strict parity/);
  const identical = describeDistChange(before,before,{beforeCount:3,afterCount:3,added:[],removed:[],modified:[]});
  assert.equal(verifyDistChange(identical,'true'),'identical');
  assert.throws(()=>verifyDistChange(identical,'false',identical.changeSha256), /differs/);
});

test('intentional dist changes must match the reviewed paths, sizes and byte hashes',()=>{
  assert.equal(verifyDistChange(reviewed,'false',reviewed.changeSha256),'reviewed-change');
  assert.throws(()=>verifyDistChange(reviewed,'false'), /missing reviewed/);
  const reordered = describeDistChange(before,{files:[...after.files].reverse()},diff);
  assert.equal(reordered.changeSha256,reviewed.changeSha256);
  const modified = describeDistChange(before,{files:[...after.files.slice(0,2),row('changed.html','f')]},diff);
  assert.throws(()=>verifyDistChange(modified,'false',reviewed.changeSha256), /differs/);
  assert.deepEqual(reviewed.changes.map(x=>x.path),['added.html','changed.html','removed.html']);
});
