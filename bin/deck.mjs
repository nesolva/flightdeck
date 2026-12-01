#!/usr/bin/env node
// A hook comes first and keeps to itself: no output, no SQLite, and exit 0 whatever happens (exit 2 would block
// the agent's turn). Only `hook claude ask` prints, and it writes its answer itself before it returns.
if (process.argv[2] === 'hook') {
  // The `ask` hook can wait for hours; when Claude stops it, the connection goes with the process.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => process.exit(0));
  process.on('uncaughtException', () => process.exit(0));
  process.on('unhandledRejection', () => process.exit(0));
  try {
    const { runHook } = await import('../src/hooks/run.mjs');
    await runHook(process.argv.slice(3));
  } catch {
    // Flightdeck itself is broken: the session must not notice.
  }
  process.exit(0);
}

if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error(`fdeck needs Node 24 or newer (this is ${process.versions.node})`);
  process.exit(1);
}

// node:sqlite is still flagged experimental on some Node versions. That warning would be noise on every command.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  const type = typeof rest[0] === 'string' ? rest[0] : (rest[0]?.type ?? warning?.name);
  if (type !== 'ExperimentalWarning') emitWarning.call(process, warning, ...rest);
};

// `fdeck … | head -1` closes the pipe early; that is not an error.
process.stdout.on('error', (error) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

const { main } = await import('../src/cli/_main.mjs');
process.exitCode = await main(process.argv.slice(2));
