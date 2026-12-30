// Runs the adapter by itself, speaking DAP over stdin and stdout.
import * as path from 'node:path';
import { QB64Session } from './session.ts';

const session = new QB64Session(path.join(__dirname, 'launcher.js'));
process.on('SIGTERM', () => session.shutdown());
session.start(process.stdin, process.stdout);
