// `bin/deck.mjs` runs `fdeck hook` itself, before the CLI can print or exit non-zero. This file documents it.
import { runHook } from '../hooks/run.mjs';

export default {
  summary: 'record a session event (run by the hooks `fdeck install` adds)',
  usage: 'fdeck hook <claude|cursor> <event>',
  details: [
    'Reads the hook payload on stdin and writes sessions/<tool>-<id>.json in the data dir.',
    'Prints nothing and always exits 0. Errors go to flightdeck.log, without payload text.',
    '`fdeck hook claude usage` is a status line, not an event: it saves the plan\'s usage in usage.json and nothing else.',
    '`fdeck hook claude ask` is the one exception: it passes Claude\'s question to the Flightdeck app and, when you',
    'answer there, prints that answer for Claude. With no app running it leaves at once and Claude asks as usual.',
  ],
  positionals: 2,
  async run(ctx) {
    return runHook(ctx.positionals, { env: ctx.env });
  },
};
