// `bin/deck.mjs` runs `fdeck hook` itself, before the CLI can print or exit non-zero. This file documents it.
import { runHook } from '../hooks/run.mjs';

export default {
  summary: 'record a session event (run by the hooks `fdeck install` adds)',
  usage: 'fdeck hook <claude|cursor> <event>',
  details: [
    'Reads the hook payload on stdin and writes sessions/<tool>-<id>.json in the data dir.',
    'Prints nothing and always exits 0. Errors go to flightdeck.log, without payload text.',
  ],
  positionals: 2,
  async run(ctx) {
    return runHook(ctx.positionals, { env: ctx.env });
  },
};
