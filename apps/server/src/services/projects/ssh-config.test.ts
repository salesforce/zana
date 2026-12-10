import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSshConfig } from './ssh-config.js';

// Generic ssh_config parser. User values in these fixtures are arbitrary; the
// parser returns every concrete host regardless of user.
describe('parseSshConfig', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ssh-config-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('returns empty list when file is missing', async () => {
    const hosts = await parseSshConfig(join(dir, 'does-not-exist'));
    expect(hosts).toEqual([]);
  });

  it('returns every concrete host with its alias, hostname, and user', async () => {
    const cfg = join(dir, 'config');
    await writeFile(
      cfg,
      [
        'Host devbox',
        '  HostName 10.0.0.5',
        '  User example-user',
        '',
        'Host personal',
        '  HostName work.example.com',
        '  User alice',
        '',
        'Host noUser',
        '  HostName plain.example.com'
      ].join('\n')
    );
    const hosts = await parseSshConfig(cfg);
    expect(hosts).toEqual([
      { alias: 'devbox', hostname: '10.0.0.5', user: 'example-user' },
      { alias: 'personal', hostname: 'work.example.com', user: 'alice' },
      { alias: 'noUser', hostname: 'plain.example.com', user: undefined }
    ]);
  });

  it('captures a ProxyJump line, and treats `ProxyJump none` as absent', async () => {
    const cfg = join(dir, 'config');
    await writeFile(
      cfg,
      [
        'Host viabastion',
        '  HostName 10.0.0.9',
        '  User example-user',
        '  ProxyJump jump@bastion.example.com',
        '',
        'Host direct',
        '  HostName d.example.com',
        '  User example-user',
        '  ProxyJump none'
      ].join('\n')
    );
    const hosts = await parseSshConfig(cfg);
    expect(hosts).toEqual([
      {
        alias: 'viabastion',
        hostname: '10.0.0.9',
        user: 'example-user',
        proxyJump: 'jump@bastion.example.com'
      },
      { alias: 'direct', hostname: 'd.example.com', user: 'example-user', proxyJump: undefined }
    ]);
  });

  it('skips wildcard hosts', async () => {
    const cfg = join(dir, 'config');
    await writeFile(
      cfg,
      ['Host *', '  User example-user', '', 'Host real', '  HostName r.example.com', '  User example-user'].join('\n')
    );
    const hosts = await parseSshConfig(cfg);
    expect(hosts.map((h) => h.alias)).toEqual(['real']);
  });

  it('skips multi-alias Host lines (treated as pattern blocks)', async () => {
    // A Host line with multiple aliases is a pattern block, not a list of
    // pickable targets, so we drop the whole block.
    const cfg = join(dir, 'config');
    await writeFile(
      cfg,
      [
        'Host a b c',
        '  HostName shared.example.com',
        '  User example-user',
        '',
        'Host real',
        '  HostName r.example.com',
        '  User example-user'
      ].join('\n')
    );
    const hosts = await parseSshConfig(cfg);
    expect(hosts.map((h) => h.alias)).toEqual(['real']);
  });

  it('follows Include with glob', async () => {
    const cfg = join(dir, 'config');
    const inc = join(dir, 'conf.d');
    await mkdir(inc);
    await writeFile(join(inc, 'one.conf'), 'Host one\n  HostName one.example.com\n  User example-user\n');
    await writeFile(join(inc, 'two.conf'), 'Host two\n  HostName two.example.com\n  User example-user\n');
    await writeFile(
      cfg,
      ['Host top', '  HostName top.example.com', '  User example-user', '', `Include ${inc}/*.conf`].join('\n')
    );
    const hosts = await parseSshConfig(cfg);
    expect(hosts.map((h) => h.alias).sort()).toEqual(['one', 'top', 'two']);
  });

  it('ignores comments and blank lines', async () => {
    const cfg = join(dir, 'config');
    await writeFile(
      cfg,
      ['# comment', '', 'Host h1', '  # inner comment', '  HostName h.example.com', '  User example-user'].join('\n')
    );
    const hosts = await parseSshConfig(cfg);
    expect(hosts).toEqual([{ alias: 'h1', hostname: 'h.example.com', user: 'example-user' }]);
  });

  it('avoids infinite recursion on Include cycles', async () => {
    const a = join(dir, 'a');
    const b = join(dir, 'b');
    await writeFile(
      a,
      [`Include ${b}`, 'Host onlya', '  HostName a.example.com', '  User example-user'].join('\n')
    );
    await writeFile(
      b,
      [`Include ${a}`, 'Host onlyb', '  HostName b.example.com', '  User example-user'].join('\n')
    );
    const hosts = await parseSshConfig(a);
    const aliases = hosts.map((h) => h.alias).sort();
    expect(aliases).toEqual(['onlya', 'onlyb']);
  });
});
