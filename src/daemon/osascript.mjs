// macOS notifications. The text comes from session titles and roadmaps, so it goes in as arguments to the script and
// is never part of its source, and `osascript` runs with an argument array, never through a shell.
import { run } from '../collect/run.mjs';

const SCRIPT = [
  'on run argv',
  'display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv)',
  'end run',
];

// With `notify.sound`, the macOS default sound, named by a constant: nothing from config goes into the script.
const SOUND_SCRIPT = [
  SCRIPT[0],
  'display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv) sound name (item 4 of argv)',
  SCRIPT[2],
];
const SOUND = 'default';

export const notificationArgs = ({ body, title, subtitle, sound = false }) => [
  ...(sound ? SOUND_SCRIPT : SCRIPT).flatMap((line) => ['-e', line]),
  // Ends the options, so text that starts with `-` is text.
  '--',
  body,
  title,
  subtitle,
  ...(sound ? [SOUND] : []),
];

export async function sendNotification(note) {
  const result = await run('/usr/bin/osascript', notificationArgs(note), { timeout: 10_000 });
  if (result.code !== 0) throw Object.assign(new Error('osascript failed'), { code: `osascript exit ${result.code}` });
}
