import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../native/app/', import.meta.url));
const bundle = fileURLToPath(new URL('../vendor/darwin.noindex/Flightdeck.app/Contents/', import.meta.url));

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

test('the shipped app sits in a folder that Spotlight skips, so only the installed one is found', () => {
  const root = fileURLToPath(new URL('../vendor/', import.meta.url));
  const apps = fs.readdirSync(root, { recursive: true }).map(String).filter((file) => file.endsWith('.app'));
  assert.equal(apps.length, 1);
  assert.match(apps[0], /\.noindex\//);
});
