import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { modalTransport } from './adapters/modal-transport.ts';

const flag = '--confirm-paid-modal';
const size = { cpu: 0.5, memoryMiB: 1024, minutes: 3 };
const imageId = /^im-[a-zA-Z0-9_-]{1,128}$/;

export async function qualify(args, env, factory, signal, report) {
  const { ZANA_MODAL_LIVE_TOKEN_ID: tokenId, ZANA_MODAL_LIVE_TOKEN_SECRET: tokenSecret,
    ZANA_MODAL_LIVE_APP: appName, ZANA_MODAL_LIVE_IMAGE: image } = env;
  if (args.length !== 1 || args[0] !== flag || ![tokenId, tokenSecret].every(value => typeof value === 'string' && /^[!-~]{1,512}$/.test(value)) ||
      !appName || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(appName) || !imageId.test(image)) {
    report(`Refused: require ${flag} and ZANA_MODAL_LIVE_{TOKEN_ID,TOKEN_SECRET,APP,IMAGE}.`);
    return 2;
  }

  const nonce = randomBytes(16).toString('hex');
  const path = `/var/tmp/zana-modal-${nonce}`;
  const fixture = Buffer.from(`disposable fixture ${nonce}\n`);
  let stage = 'preflight';
  let transport;
  let snapshot;
  let failed = false;

  async function exercise(base, originalId) {
    const key = `zana-${randomBytes(16).toString('hex')}`;
    const label = originalId ? 'restore' : 'initial';
    stage = `${label} allocation lookup`;
    if (await transport.find(key, signal) !== undefined) throw new Error();
    signal.throwIfAborted();
    stage = `${label} create`;
    report(`Disposable ${label} allocation: ${key}`);
    let id;
    let verified = false;
    try {
      id = await transport.create({ key, image: base, ...size }, signal);
      stage = `${label} identity`;
      if (!id || id === originalId || await transport.find(key, signal) !== id) throw new Error();
      verified = true;
      if (await transport.inspect(id, signal) !== 'running') throw new Error();
      stage = `${label} fixture verification`;
      if (!originalId) await transport.write(id, path, fixture, signal);
      const stdin = Buffer.from(`${label} stdin\n`);
      const output = await transport.exec(id, ['/bin/cat', path, '-'], stdin, signal);
      if (output !== Buffer.concat([fixture, stdin]).toString()) throw new Error();
      if (!originalId) {
        signal.throwIfAborted();
        stage = 'snapshot';
        const saved = await transport.snapshot(id, 1, signal);
        if (!imageId.test(saved) || saved === image) throw new Error();
        snapshot = saved;
      }
      return id;
    } finally {
      const cleanup = AbortSignal.timeout(30_000);
      try {
        const found = verified ? id : await transport.find(key, cleanup);
        if (!found || (id && id !== found)) throw new Error();
        await transport.terminate(found, cleanup);
        for (;;) {
          const state = await transport.inspect(found, cleanup);
          if (state === 'missing' || state === 'stopped') break;
          await delay(500, undefined, { signal: cleanup });
        }
      } catch {
        report(`Cleanup unconfirmed for ${key}; check Modal manually.`);
        failed = true;
      }
    }
  }

  try {
    signal.throwIfAborted();
    transport = factory({ tokenId, tokenSecret, appName, image });
    await transport.preflight(signal);
    const originalId = await exercise(image);
    signal.throwIfAborted();
    if (!failed) await exercise(snapshot, originalId);
    signal.throwIfAborted();
  } catch {
    failed = true;
    report(`Qualification failed during ${stage}.`);
    if (stage === 'snapshot' && !snapshot) report('Snapshot outcome unknown; check Modal for a one-day image.');
  } finally {
    if (snapshot) {
      try { await transport.deleteSnapshot(snapshot, AbortSignal.timeout(30_000)); }
      catch {
        failed = true;
        report('Snapshot deletion unconfirmed; check Modal for a one-day image.');
      }
    }
  }
  if (signal.aborted) failed = true;
  if (!failed) report('Modal live qualification passed; both machines stopped and snapshot deleted.');
  return failed ? 1 : 0;
}

if (import.meta.main) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)]);
    process.exitCode = await qualify(process.argv.slice(2), process.env, modalTransport, signal, console.error);
  } catch {
    console.error('Modal qualification failed; check disposable resources manually.');
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
