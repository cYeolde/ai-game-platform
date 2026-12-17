import { readFileSync } from 'node:fs';
import { smokeGame } from './smoke-runner.js';

process.stdout.write(JSON.stringify(smokeGame(JSON.parse(readFileSync(0, 'utf8')))));
