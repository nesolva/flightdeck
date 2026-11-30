import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../native/menubar/', import.meta.url));

test('the committed menu-bar helper was built from the source next to it', () => {
  const recorded = fs.readFileSync(`${dir}SOURCE.sha256`, 'utf8').trim().split('\n')
    .map((line) => line.split(/\s+/)).map(([hash, file]) => [file, hash]);
  assert.deepEqual(recorded.map(([file]) => file).sort(), ['build.sh', 'main.swift']);
  for (const [file, hash] of recorded) {
    const actual = createHash('sha256').update(fs.readFileSync(dir + file)).digest('hex');
    assert.equal(actual, hash, `${file} changed: run native/menubar/build.sh and commit the binary with it`);
  }
});
