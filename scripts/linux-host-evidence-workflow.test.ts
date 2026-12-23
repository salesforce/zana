import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const { load } = createRequire(import.meta.url)('js-yaml');
const workflow = load(readFileSync(new URL('../.github/workflows/linux-host-evidence.yml', import.meta.url), 'utf8'));
const job = workflow.jobs['appimage-sandbox'];
const steps: any[] = job.steps;
const text = steps.map((step) => `${step.run ?? ''}\n${step.uses ?? ''}`).join('\n');

describe('Linux host evidence workflow (#1214 PR 8 prerequisite)', () => {
  it('is manual only and read-only, so it cannot publish', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(text).not.toMatch(/gh release|--publish always|upload-release/);
    expect(text).toContain('--publish never');
  });

  it('runs on the pinned Ubuntu 24.04 runner and records the namespace policy before anything else', () => {
    expect(job['runs-on']).toBe('ubuntu-24.04');
    const policy = steps.findIndex((step) => /apparmor_restrict_unprivileged_userns/.test(step.run ?? ''));
    expect(policy).toBeGreaterThanOrEqual(0);
    expect(policy).toBeLessThan(steps.findIndex((step) => /pnpm install/.test(step.run ?? '')));
  });

  it('runs under both namespace policies and records a failed bwrap probe instead of stopping', () => {
    expect(job.strategy.matrix.userns).toEqual(['restricted', 'relaxed']);
    expect(job.strategy['fail-fast']).toBe(false);
    const relax = steps.find((step) => /sysctl -w kernel\.apparmor_restrict_unprivileged_userns=0/.test(step.run ?? ''));
    expect(relax.if).toBe("matrix.userns == 'relaxed'");
    const probe = steps.find((step) => /bwrap --unshare-user/.test(step.run ?? ''));
    expect(probe.run).toContain('bwrap probe FAILED');
    expect(probe.run).not.toMatch(/&&\s*echo "bwrap probe ok"/);
    // The relax step must run before the probe, or the relaxed leg records the restricted result.
    expect(steps.indexOf(relax)).toBeLessThan(steps.indexOf(probe));
    const diagnose = steps.find((step) => /bwrap launch FAILED/.test(step.run ?? ''));
    expect(diagnose.run).toContain('ELECTRON_RUN_AS_NODE=1');
    for (const flag of ['--die-with-parent', '--new-session', '--seccomp 4', ' -- "$exe"']) expect(diagnose.run).toContain(flag);
    expect(diagnose.run).toContain('copy to $root failed');
    expect(steps.indexOf(diagnose)).toBeLessThan(steps.findIndex((step) => /plugin-sandbox-harness/.test(step.run ?? '')));
    const upload = steps.find((step) => /upload-artifact/.test(step.uses ?? ''));
    expect(upload.with['include-hidden-files']).toBe(true);
    expect(steps.some((step) => step.run === 'node scripts/check-electron-linux-deps.mjs')).toBe(true);
  });

  it('resolves the app executable from the .desktop Exec line and rejects helper binaries', () => {
    const locate = steps.find((step) => /--appimage-extract/.test(step.run ?? ''));
    expect(locate.run).toContain('*.desktop');
    expect(locate.run).toMatch(/\^Exec=/);
    expect(locate.run).toMatch(/\^Icon=/);
    expect(locate.run).not.toContain('head -n 1)\n          test -n "$exe"');
    expect(locate.run).not.toMatch(/find dist\/squashfs-root/);
    for (const helper of ['AppRun', 'chrome_crashpad_handler', 'chrome-sandbox']) expect(locate.run).toContain(helper);
  });

  it('gives the AppImage build the same heap limit as the release build', () => {
    const build = steps.find((step) => /run package --linux/.test(step.run ?? ''));
    expect(build.env.NODE_OPTIONS).toBe('--max-old-space-size=6144');
  });

  it('runs the strict harness against the extracted AppImage, not the checkout build (first of two strict harness runs)', () => {
    const harness = steps.find((step) => /plugin-sandbox-harness/.test(step.run ?? ''));
    expect(harness.env.ZCC_E2E_EXECUTABLE_PATH).toBe('${{ env.APP_PATH }}');
    expect(harness.env.ZCC_E2E_PLUGIN_SANDBOX_LINUX).toBe('1');
    expect(harness['continue-on-error']).toBeUndefined();
    expect(text).toContain('--appimage-extract');
    expect(steps.findIndex((step) => /--appimage-extract/.test(step.run ?? ''))).toBeLessThan(steps.indexOf(harness));
  });

  it('checks refusal plus the Inbox notice on the restricted leg and the strict harness only on the relaxed leg', () => {
    const refuse = steps.find((step) => /plugin-sandbox-refuse/.test(step.run ?? ''));
    expect(refuse.if).toBe("matrix.userns == 'restricted'");
    expect(refuse.env.ZCC_E2E_EXECUTABLE_PATH).toBe('${{ env.APP_PATH }}');
    // The refuse spec is skipped when the Linux opt-in is set, so the step must not set it.
    expect(refuse.env.ZCC_E2E_PLUGIN_SANDBOX_LINUX).toBeUndefined();
    expect(refuse['continue-on-error']).toBeUndefined();
    const harness = steps.find((step) => /plugin-sandbox-harness/.test(step.run ?? ''));
    expect(harness.if).toBe("matrix.userns == 'relaxed'");
  });

  it('also runs the strict harness against the AppImage itself, mounted through FUSE, on the relaxed leg only', () => {
    const harnessSteps = steps.filter((step) => /plugin-sandbox-harness/.test(step.run ?? ''));
    expect(harnessSteps).toHaveLength(2);
    const fuse = harnessSteps[1];
    expect(fuse.name).toMatch(/FUSE/);
    expect(fuse.if).toBe("matrix.userns == 'relaxed'");
    expect(fuse.env.ZCC_E2E_EXECUTABLE_PATH).toBe('${{ env.APPIMAGE_PATH }}');
    expect(fuse.env.ZCC_E2E_PLUGIN_SANDBOX_LINUX).toBe('1');
    expect(fuse['continue-on-error']).toBeUndefined();
    // The mount needs libfuse2 and /dev/fuse; both come before the spec, in that order.
    const install = fuse.run.indexOf('libfuse2t64');
    const device = fuse.run.indexOf('test -c /dev/fuse');
    const spec = fuse.run.indexOf('plugin-sandbox-harness');
    expect(install).toBeGreaterThanOrEqual(0);
    expect(device).toBeGreaterThan(install);
    expect(spec).toBeGreaterThan(device);
    // APPIMAGE_PATH is the .AppImage file written by the extract step, and that step runs first.
    const extract = steps.find((step) => /--appimage-extract/.test(step.run ?? ''));
    expect(extract.run).toMatch(/echo "APPIMAGE_PATH=\$GITHUB_WORKSPACE\/\$appimage" >> "\$GITHUB_ENV"/);
    expect(steps.indexOf(extract)).toBeLessThan(steps.indexOf(fuse));
  });
});
