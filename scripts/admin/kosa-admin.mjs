#!/usr/bin/env node
// The command (package.json's bin). It checks the Node version first, in plain syntax, so an older Node answers with
// one JSON line saying what to install rather than failing on code it cannot read.
import { refusal, supported } from './node-version.mjs';

if (supported(process.versions.node)) {
  import('./cli.mjs');
} else {
  process.stdout.write(JSON.stringify(refusal(process.version)) + '\n');
  process.exitCode = 2;
}
