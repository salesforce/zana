import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';

/** Test-only. Reports environment variable NAMES only, never values. */
export default function plugin(zcc: ZccPluginApi) {
  zcc.rpc.method('workerEnvKeys', () => Object.keys(process.env));
  // The host discards child output, so the shell writes its own key list (names only) to a 0600 file.
  zcc.rpc.method('spawnEnvChild', async (input) => {
    const { file } = input as { file: string };
    await zcc.process.spawn('sh', ['-c', `umask 077; env | cut -d= -f1 > "${file}"`], {});
    return { ok: true };
  });
}
