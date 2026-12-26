import { z } from 'zod';
import { derivePluginId, isPluginId } from './plugin-id.js';
import { clampToolPolicyHandlerMs } from './native-tool-policy-budget.js';
import { PLUGIN_REQUIRES_MAX, parsePluginRequires } from './plugin-requires.js';

const requiredManifestString = z.string().trim().min(1).max(256);

export const DEFAULT_PLUGIN_SKILLS_ROOT = 'skills';
export const PLUGIN_EXTRA_MAX_KEYS = 32;
export const PLUGIN_EXTRA_MAX_BYTES = 8 * 1024;
export const PLUGIN_MCP_SERVER_NAME = /^[a-z0-9][a-z0-9-]*$/;
export const PLUGIN_EXTRA_KEY = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

export const pluginBrandingSchema = z
  .object({
    icon: requiredManifestString.optional(),
    logo: z
      .object({
        light: requiredManifestString,
        dark: requiredManifestString.optional()
      })
      .strict()
      .optional()
  })
  .strict()
  .refine((branding) => branding.icon !== undefined || branding.logo !== undefined, {
    message: 'must declare at least branding.icon or branding.logo.light'
  });

export const pluginProjectTabSchema = z
  .object({
    label: requiredManifestString.optional(),
    icon: requiredManifestString.optional(),
    order: z.number().int().optional(),
    global: z.boolean().optional()
  })
  .strict();

export function isExecutableBasename(command: string): boolean {
  return (
    command.length > 0 &&
    command.length <= 256 &&
    !command.includes('/') &&
    !command.includes('\\') &&
    command !== '.' &&
    command !== '..'
  );
}

const jsonValueSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema)
  ])
);

export const pluginExtraSchema = z
  .record(z.string(), jsonValueSchema)
  .superRefine((value, ctx) => {
    const keys = Object.keys(value);
    if (keys.length > PLUGIN_EXTRA_MAX_KEYS) {
      ctx.addIssue({
        code: 'custom',
        message: `extra has at most ${PLUGIN_EXTRA_MAX_KEYS} keys`
      });
    }
    for (const key of keys) {
      if (key.length > 64 || !PLUGIN_EXTRA_KEY.test(key)) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'extra keys must match /^[a-zA-Z][a-zA-Z0-9_-]*$/ and be ≤64 chars'
        });
      }
    }
    let serialized = '';
    try {
      serialized = JSON.stringify(value) ?? '';
    } catch {
      ctx.addIssue({ code: 'custom', message: 'extra must be JSON-serializable' });
      return;
    }
    if (new TextEncoder().encode(serialized).length > PLUGIN_EXTRA_MAX_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `extra must be ≤ ${PLUGIN_EXTRA_MAX_BYTES} bytes`
      });
    }
  });

export const pluginMcpServerSchema = z
  .object({
    type: z.enum(['stdio', 'streamable-http', 'sse']),
    command: z.string().min(1).max(256).optional(),
    args: z.array(z.string().max(4096)).max(32).optional(),
    url: z.string().url().max(4096).optional(),
    env: z.record(z.string().min(1).max(256), z.string().max(4096)).optional(),
    alwaysOn: z.boolean().optional()
  })
  .strict()
  .superRefine((server, ctx) => {
    if (server.type === 'stdio') {
      if (!server.command) {
        ctx.addIssue({ code: 'custom', message: 'stdio mcp server requires command', path: ['command'] });
      } else if (!isExecutableBasename(server.command)) {
        ctx.addIssue({
          code: 'custom',
          message: 'command must be a basename (no path or shell string)',
          path: ['command']
        });
      }
    } else if (!server.url) {
      ctx.addIssue({ code: 'custom', message: 'non-stdio mcp server requires url', path: ['url'] });
    }
  });

export const pluginMcpServersSchema = z
  .record(z.string(), pluginMcpServerSchema)
  .superRefine((servers, ctx) => {
    for (const name of Object.keys(servers)) {
      if (name.length > 64 || !PLUGIN_MCP_SERVER_NAME.test(name)) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: 'mcp server name must match /^[a-z0-9][a-z0-9-]*$/ and be ≤64 chars'
        });
      }
    }
  });

/**
 * `zcc.sandbox`: what a plugin worker may reach beyond its own plugin root and data dir when the OS sandbox is
 * enforced (H7 S4). Absence of the block keeps today's worker profile. Strict, so a typo never widens access.
 * `net` is a switch (neither OS backend can scope by host); `netHosts` is documentation shown at consent, not enforced.
 * `exec` is binary names or absolute paths. Paths are absolute or `~/`-relative. `env` is exact variable names.
 */
const sandboxPath = z.string().min(1).max(1024);
const sandboxEntryList = (item: z.ZodString) => z.array(item).max(32).optional();
/**
 * A worker variable the host fills by running one fixed command outside the sandbox (bundled plugins only). The
 * command is a bare program name and argv, never a shell string, so a plugin can hold a credential without being
 * granted the keychain or the program that reads it.
 */
const sandboxEnvFromEntry = z
  .object({
    name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(64),
    command: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/).max(64),
    args: z.array(z.string().min(1).max(200)).max(8).optional()
  })
  .strict();
export type PluginSandboxEnvFrom = z.infer<typeof sandboxEnvFromEntry>;
/**
 * A small JSON file the host reads for the worker (bundled plugins only). `file` is a bare name inside the host's
 * dedicated `plugin-host-files` folder, never a path, so a manifest cannot name `auth.json` or anything else in the
 * data directory. The worker gets only the declared `keys`, each a string, number or boolean.
 */
const sandboxHostFileEntry = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]*$/).max(32),
    file: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).max(128),
    keys: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(64)).min(1).max(8)
  })
  .strict();
export type PluginSandboxHostFile = z.infer<typeof sandboxHostFileEntry>;
/**
 * A fixed loopback call the host makes for the worker (bundled plugins only). The worker names a service and an action;
 * the host reads the port and bearer token from the service's own `hostFiles` entry and calls
 * `http://127.0.0.1:<port><path>`. The path is fixed text (no `//`, no dots), params are integers with declared bounds
 * and there is no request body, so the worker can neither redirect the call nor read the token.
 */
const sandboxHostServiceParam = z
  .object({
    name: z.string().regex(/^[a-z][A-Za-z0-9]*$/).max(32),
    min: z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
    max: z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER)
  })
  .strict()
  .refine((param) => param.min <= param.max, { message: 'param min must not exceed max' });
const sandboxHostServiceAction = z
  .object({
    name: z.string().regex(/^[a-z][A-Za-z0-9-]*$/).max(48),
    method: z.enum(['GET', 'POST']).optional(),
    path: z.string().regex(/^\/[a-z0-9/_-]+$/).max(128).refine((value) => !value.includes('//'), { message: 'path must not contain //' }),
    timeoutMs: z.number().int().min(100).max(30000),
    params: z.array(sandboxHostServiceParam).max(4).optional()
  })
  .strict();
const sandboxHostServiceEntry = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]*$/).max(32),
    /** `name` of this plugin's own `hostFiles` entry that holds the port and token. */
    hostFile: z.string().regex(/^[a-z][a-z0-9-]*$/).max(32),
    portKey: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(64),
    tokenKey: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(64),
    actions: z.array(sandboxHostServiceAction).min(1).max(16)
  })
  .strict();
export type PluginSandboxHostServiceParam = z.infer<typeof sandboxHostServiceParam>;
export type PluginSandboxHostServiceAction = z.infer<typeof sandboxHostServiceAction>;
export type PluginSandboxHostService = z.infer<typeof sandboxHostServiceEntry>;
export const pluginSandboxGrantsSchema = z
  .object({
    fs: z.object({ read: sandboxEntryList(sandboxPath), write: sandboxEntryList(sandboxPath) }).strict().optional(),
    net: z.boolean().optional(),
    netHosts: sandboxEntryList(z.string().min(1).max(253)),
    exec: sandboxEntryList(z.string().min(1).max(1024)),
    env: sandboxEntryList(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(256)),
    envFrom: z.array(sandboxEnvFromEntry).max(8).optional(),
    hostFiles: z.array(sandboxHostFileEntry).max(4).optional(),
    hostServices: z.array(sandboxHostServiceEntry).max(4).optional(),
    /** Why this plugin cannot run inside a grantable profile. Shown with the grants; the sandbox does not read it. */
    exception: z.string().min(1).max(500).optional()
  })
  .strict()
  .superRefine((grants, ctx) => {
    const files = new Map((grants.hostFiles ?? []).map((file) => [file.name, file]));
    const seenServices = new Set<string>();
    const seenFiles = new Set<string>();
    // Two entries on one file would let a second, service-free name read the token file through `hostFile`.
    const fileNames = new Set<string>();
    (grants.hostFiles ?? []).forEach((file, index) => {
      if (fileNames.has(file.file)) ctx.addIssue({ code: 'custom', path: ['hostFiles', index, 'file'], message: 'each hostFiles entry needs its own file' });
      fileNames.add(file.file);
    });
    (grants.hostServices ?? []).forEach((service, index) => {
      const at = (key: string) => ['hostServices', index, key];
      if (seenServices.has(service.name)) ctx.addIssue({ code: 'custom', path: at('name'), message: 'duplicate host service name' });
      seenServices.add(service.name);
      const file = files.get(service.hostFile);
      if (!file) {
        ctx.addIssue({ code: 'custom', path: at('hostFile'), message: 'must name a declared hostFiles entry' });
        return;
      }
      if (seenFiles.has(service.hostFile)) ctx.addIssue({ code: 'custom', path: at('hostFile'), message: 'each host service needs its own hostFiles entry' });
      seenFiles.add(service.hostFile);
      if (!file.keys.includes(service.portKey)) ctx.addIssue({ code: 'custom', path: at('portKey'), message: 'must be a declared key of the host file' });
      if (!file.keys.includes(service.tokenKey)) ctx.addIssue({ code: 'custom', path: at('tokenKey'), message: 'must be a declared key of the host file' });
      if (service.portKey === service.tokenKey) ctx.addIssue({ code: 'custom', path: at('tokenKey'), message: 'portKey and tokenKey must differ' });
      const actions = new Set<string>();
      for (const action of service.actions) {
        if (actions.has(action.name)) ctx.addIssue({ code: 'custom', path: at('actions'), message: 'duplicate action name' });
        actions.add(action.name);
        const names = (action.params ?? []).map((param) => param.name);
        if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', path: at('actions'), message: 'duplicate param name' });
      }
    });
  });
export type PluginSandboxGrants = z.infer<typeof pluginSandboxGrantsSchema>;

/** `zcc.cliAgents` tokens (#861): write access to CLI agent prompts. `insert` adds text; `submit` sends it after a per-call user approval. */
export const PLUGIN_CLI_AGENT_GRANTS = ['insert', 'submit'] as const;
export type PluginCliAgentGrant = (typeof PLUGIN_CLI_AGENT_GRANTS)[number];

export const pluginZccManifestSchema = z
  .object({
    name: requiredManifestString,
    description: requiredManifestString,
    branding: pluginBrandingSchema,
    server: requiredManifestString.optional(),
    app: requiredManifestString.optional(),
    host: requiredManifestString.optional(),
    pty: requiredManifestString.optional(),
    skills: z.array(requiredManifestString).optional(),
    mcpServers: pluginMcpServersSchema.optional(),
    extra: pluginExtraSchema.optional(),
    requires: z.array(requiredManifestString).max(PLUGIN_REQUIRES_MAX).optional(),
    toolPolicy: z.boolean().optional(),
    toolPolicyTimeoutMs: z.number().finite().optional(),
    projectTab: pluginProjectTabSchema.optional(),
    peers: z.boolean().optional(),
    promptAccess: z.boolean().optional(),
    cliAgents: z.array(z.enum(PLUGIN_CLI_AGENT_GRANTS)).max(2).optional(),
    toolResults: z.literal('preview').optional(),
    sandbox: pluginSandboxGrantsSchema.optional(),
    themes: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/).max(64),
            name: requiredManifestString,
            description: requiredManifestString.optional(),
            css: requiredManifestString
          })
          .strict()
      )
      .optional()
  })
  .strict()
  .refine((block) => block.server !== undefined || block.app !== undefined, {
    message: 'must declare at least zcc.server or zcc.app'
  })
  .refine((block) => block.toolPolicy !== true || block.server !== undefined, {
    message: 'zcc.toolPolicy requires zcc.server'
  });

export const pluginPackageJsonSchema = z
  .object({
    name: requiredManifestString,
    version: requiredManifestString,
    engines: z
      .object({
        zcc: requiredManifestString.optional(),
        zccPluginSdk: requiredManifestString.optional()
      })
      .optional(),
    zcc: pluginZccManifestSchema
  })
  .passthrough();

export type PluginPackageJson = z.infer<typeof pluginPackageJsonSchema>;
export type PluginZccManifest = z.infer<typeof pluginZccManifestSchema>;
export type PluginMcpServerContribution = z.infer<typeof pluginMcpServerSchema> & { name: string };
export type PluginExtra = Record<string, unknown>;

/**
 * BB rule: omitted `skills` defaults to `["skills"]`; an empty array opts out.
 * A trailing `/*` is stripped and ignored.
 */
export function normalizeSkillsRootPaths(skills: string[] | undefined): string[] {
  if (skills === undefined) return [DEFAULT_PLUGIN_SKILLS_ROOT];
  return skills.map((entry) => entry.replace(/\/\*$/, '').trim()).filter((entry) => entry.length > 0);
}

export interface PluginManifest {
  id: string;
  packageName: string;
  version: string;
  name: string;
  description: string;
  branding: PluginZccManifest['branding'];
  serverEntry: string | null;
  appEntry: string | null;
  hostEntry: string | null;
  ptyEntry: string | null;
  skillsRootPaths: string[];
  skillNames: string[];
  mcpServers: PluginMcpServerContribution[];
  extra: PluginExtra;
  requires: string[];
  toolPolicy: boolean | undefined;
  /** `zcc.toolPolicyTimeoutMs` clamped to [1000, 9000] ms; default 5000. */
  toolPolicyTimeoutMs: number;
  projectTab: PluginZccManifest['projectTab'];
  /** Declares the peer SDK (links to other installs); gates the core Peers settings page. */
  peers: boolean;
  /** Declares `zcc.promptAccess: true`: dispatch admission handlers receive redacted, capped prompt text. */
  promptAccess: boolean;
  /** `zcc.cliAgents` tokens the plugin declared (deduped); empty when absent. Unset means the SDK write methods deny. */
  cliAgents: ReadonlySet<PluginCliAgentGrant>;
  /** Declares `zcc.toolResults: 'preview'`: `tool.settled` events carry a redacted, capped `outputPreview`. */
  toolResults: 'preview' | undefined;
  themes: NonNullable<PluginZccManifest['themes']>;
  /** `zcc.sandbox` grants; undefined when the plugin declares none. */
  sandbox: PluginSandboxGrants | undefined;
  engines: { zcc?: string; zccPluginSdk?: string };
}

export function readPluginManifest(packageJson: unknown): PluginManifest {
  const parsed = pluginPackageJsonSchema.parse(packageJson);
  const id = derivePluginId(parsed.name);
  if (!isPluginId(id)) {
    throw new Error(`derived plugin id "${id}" is reserved or invalid`);
  }
  const mcpServers: PluginMcpServerContribution[] = Object.entries(parsed.zcc.mcpServers ?? {}).map(
    ([name, server]) => ({ name, ...server })
  );
  return {
    id,
    packageName: parsed.name,
    version: parsed.version,
    name: parsed.zcc.name,
    description: parsed.zcc.description,
    branding: parsed.zcc.branding,
    serverEntry: parsed.zcc.server ?? null,
    appEntry: parsed.zcc.app ?? null,
    hostEntry: parsed.zcc.host ?? null,
    ptyEntry: parsed.zcc.pty ?? null,
    skillsRootPaths: normalizeSkillsRootPaths(parsed.zcc.skills),
    skillNames: [],
    mcpServers,
    extra: parsed.zcc.extra ?? {},
    requires: parsePluginRequires(parsed.zcc.requires),
    toolPolicy: parsed.zcc.toolPolicy,
    toolPolicyTimeoutMs: clampToolPolicyHandlerMs(parsed.zcc.toolPolicyTimeoutMs),
    projectTab: parsed.zcc.projectTab,
    peers: parsed.zcc.peers === true,
    promptAccess: parsed.zcc.promptAccess === true,
    cliAgents: new Set(parsed.zcc.cliAgents ?? []),
    toolResults: parsed.zcc.toolResults === 'preview' ? 'preview' : undefined,
    themes: parsed.zcc.themes ?? [],
    sandbox: parsed.zcc.sandbox,
    engines: {
      zcc: parsed.engines?.zcc,
      zccPluginSdk: parsed.engines?.zccPluginSdk
    }
  };
}
