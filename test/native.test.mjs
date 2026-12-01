import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../native/app/', import.meta.url));
const bundle = fileURLToPath(new URL('../vendor/darwin/Flightdeck.app/Contents/', import.meta.url));

test('the committed app was built from the source next to it', () => {
  const recorded = fs.readFileSync(`${dir}SOURCE.sha256`, 'utf8').trim().split('\n')
    .map((line) => line.split(/\s+/)).map(([hash, file]) => [file, hash]);
  assert.deepEqual(recorded.map(([file]) => file).sort(), ['Info.plist', 'build.sh', 'main.swift']);
  for (const [file, hash] of recorded) {
    const actual = createHash('sha256').update(fs.readFileSync(dir + file)).digest('hex');
    assert.equal(actual, hash, `${file} changed: run native/app/build.sh and commit the app with it`);
  }
  // Copied into the bundle as they are: an edit made there, or an icon changed without a rebuild, shows here.
  for (const [source, built] of [['Info.plist', 'Info.plist'], ['Flightdeck.icns', 'Resources/Flightdeck.icns']]) {
    assert.ok(fs.readFileSync(dir + source).equals(fs.readFileSync(bundle + built)),
      `${built} in the app is not native/app/${source}: run native/app/build.sh`);
  }
});
