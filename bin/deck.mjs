#!/usr/bin/env node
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
