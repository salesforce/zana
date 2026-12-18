import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { clients } from './client.js';
import { runCli } from './cli.js';
import { privatePath } from './private-path.js';

export function standalone(argv: string[], file: string | undefined, signal?: AbortSignal) {
  return runCli(argv, async cancel => {
    if (!file) throw new Error('Missing client configuration');
    privatePath(dirname(file), true);
    return clients(JSON.parse(readFileSync(privatePath(file), 'utf8')), cancel);
  }, signal);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  const result = await standalone(process.argv.slice(2), process.env.ZANA_REMOTE_CLIENT, controller.signal);
  process.stdout.write(result.stdout);
  process.exitCode = result.exitCode;
}
