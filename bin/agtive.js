#!/usr/bin/env node

// Ignore EPIPE/EIO on stdout so commands like `agtive list | head -n 1`
// finish quietly instead of crashing with an uncaught exception. Do not call
// process.exit here: run.js manages its own stream lifecycle and always saves
// the archive record regardless of pipe state.
process.stdout.on('error', (error) => {
  if (error && (error.code === 'EPIPE' || error.code === 'EIO')) {
    return;
  }
});

import { main } from '../src/cli.js';

const exitCode = await main(process.argv.slice(2));

if (typeof exitCode === 'number') {
  process.exitCode = exitCode;
}
