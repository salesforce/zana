import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Major version of the Node release the repo pins (`volta.node`). */
export function pinnedNodeMajor(pkgPath = `${root}package.json`) {
  const pinned = JSON.parse(readFileSync(pkgPath, 'utf8')).volta?.node;
  const major = Number.parseInt(String(pinned ?? ''), 10);
  return Number.isInteger(major) ? major : undefined;
}

/**
 * Returns an error message when the running Node major differs from the pinned one, else undefined.
 * Tests depend on Node internals (jsdom storage, zlib output); a different major fails them for
 * reasons unrelated to the change. `ZANA_ALLOW_NODE_MISMATCH=1` opts out deliberately.
 */
export function nodeMismatchMessage({
  running = process.versions.node,
  pinned = pinnedNodeMajor(),
  env = process.env,
} = {}) {
  if (env.ZANA_ALLOW_NODE_MISMATCH === '1' || pinned == null) return undefined;
  const major = Number.parseInt(running, 10);
  if (major === pinned) return undefined;
  return `Node ${running} is running but this repo pins Node ${pinned}.x (package.json volta.node, .nvmrc). `
    + `Switch with "nvm use" / "volta install node@${pinned}", or set ZANA_ALLOW_NODE_MISMATCH=1 to override.`;
}

export function assertNodeMajor(options) {
  const message = nodeMismatchMessage(options);
  if (message) throw new Error(message);
}
