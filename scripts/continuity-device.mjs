#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installContinuityDevice, rotateControllerToken } from '../plugins/bots/src/continuity-device.ts';

export async function installDevice(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { file: { type: 'string' }, project: { type: 'string' } }
  });
  if (positionals.length === 1 && positionals[0] === 'rotate' && values.file && values.project === undefined) {
    return rotateControllerToken(resolve(values.file));
  }
  if (positionals.length !== 1 || positionals[0] !== 'install' || !values.file || values.project === '') {
    throw new Error(
      'Usage: node scripts/continuity-device.mjs install --file <device.json> [--project /absolute/checkout] | rotate --file <controller.json>'
    );
  }
  return installContinuityDevice(resolve(values.file), values.project);
}

export async function main(argv) {
  try {
    console.log(JSON.stringify(await installDevice(argv)));
    return 0;
  } catch (error) {
    console.error(
      error?.code === 'EEXIST'
        ? 'An existing installation was left unchanged.'
        : 'Cannot enroll the device. Use a private 0600 file, an authorized checkout and matching installation. Install the standby owner first.'
    );
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  process.exitCode = await main(process.argv.slice(2));
}
