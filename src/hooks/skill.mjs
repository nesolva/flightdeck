// The skill that teaches an agent to keep Flightdeck up to date, put where each tool looks for the user's own: a
// `skills` folder beside its settings. A copy the user changed is kept as `SKILL.md.flightdeck-bak` before it is replaced.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { replaceFile } from '../platform/files.mjs';
import { targets } from './install.mjs';
import { readJson, writeJson } from './session-files.mjs';

const SHIPPED = fileURLToPath(new URL('../../skill/SKILL.md', import.meta.url));
const WITH_SKILLS = new Set(['claude', 'codex']);
const stateFile = (home) => path.join(home, 'install.json');
const hash = (text) => createHash('sha256').update(text).digest('hex');

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`cannot read ${file}: ${error.code}`);
  }
};

// One entry per tool: { tool, file, before, after, changed }. `after` null takes it out.
export function planSkills(env, home, { remove = false, source = SHIPPED } = {}) {
  const shipped = fs.readFileSync(source, 'utf8');
  const known = readJson(stateFile(home))?.skills ?? {};
  return targets(env).filter(({ tool }) => WITH_SKILLS.has(tool)).map(({ tool, file }) => {
    const target = path.join(path.dirname(file), 'skills', 'flightdeck', 'SKILL.md');
    const before = read(target);
    const ours = before !== null && (before === shipped || hash(before) === known[tool]);
    // Removing takes only a copy nobody changed.
    const changed = remove ? ours : before !== shipped;
    return { tool, file: target, before, after: remove ? null : shipped, changed, edited: before !== null && !ours };
  });
}

// Writes one, and returns the backup's path when it made one.
export function writeSkill(home, { tool, file, before, after, edited }) {
  let backup = null;
  if (after === null) {
    fs.rmSync(file, { force: true });
    try {
      fs.rmdirSync(path.dirname(file));
    } catch {
      // Something else is in there: it is the user's.
    }
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (before !== null && edited) {
      backup = `${file}.flightdeck-bak`;
      fs.writeFileSync(backup, before);
    }
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, after);
    replaceFile(temp, file);
  }
  const state = readJson(stateFile(home)) ?? {};
  const skills = { ...state.skills };
  if (after === null) delete skills[tool];
  else skills[tool] = hash(after);
  writeJson(stateFile(home), { ...state, skills });
  return backup;
}
