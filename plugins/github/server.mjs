import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  formatGithubMentionContext,
  githubMentionFallbackItems,
  githubMentionItemsFromList,
  parseGithubMentionId
} from './mentions.mjs';
import { createCredentialSource, createGhRunner, loadGithubCredentials } from './credentials.mjs';

const execFileAsync = promisify(execFile);

async function defaultGhJson(args, timeoutMs = 8_000, signal) {
  const { stdout } = await execFileAsync('gh', args, { timeout: timeoutMs, maxBuffer: 256 * 1024, windowsHide: true, signal });
  return JSON.parse(String(stdout));
}

const REVIEW_LIMIT = 100;

/** Starter signal for the review queue returned by `gh search prs`. */
export function reviewSignal(entries) {
  if (!Array.isArray(entries)) return null;
  const count = entries.length;
  return {
    value: count >= REVIEW_LIMIT ? `${REVIEW_LIMIT}+` : String(count),
    label: count === 1 ? 'review waiting on you' : 'reviews waiting on you',
    ...(count > 0 ? { attention: true } : {})
  };
}

export default function plugin(zcc, deps = {}) {
  // `gh` runner is injectable so tests can drive search/resolve deterministically
  // without spawning the real CLI (a real subprocess flakes under parallel load).
  const ghJson = deps.ghJson ?? defaultGhJson;
  const settings = zcc.settings.define({
    repo: { type: 'string', label: 'Repository (owner/name)' },
    machineGitCredentialsEnabled: {
      type: 'boolean',
      label: 'Forward the GitHub CLI login to remote machines',
      description:
        'Lets git and gh work on your other machines without signing in there: sessions on a non-primary machine get a GH_TOKEN from this computer\'s `gh auth login`, and git uses it for github.com over HTTPS. Held in memory only, never saved. A GH_TOKEN already set on the machine always wins. Off until you turn it on; turning it off stops forwarding at once.',
      default: false
    },
    machineGitCommitIdentity: {
      type: 'boolean',
      label: 'Also commit as your GitHub account on remote machines',
      description:
        'Sets the git author and committer of those sessions to your GitHub login and email. This replaces any user.name and user.email configured on the machine, so leave it off where git is already set up.',
      default: false
    },
    machineGitSshRemotes: {
      type: 'boolean',
      label: 'Also send GitHub SSH remotes over HTTPS on remote machines',
      description:
        'Rewrites git@github.com: and ssh://git@github.com/ remotes to HTTPS so they use the forwarded token. Useful on machines without a GitHub SSH key; on a machine with a working key it routes around that key.',
      default: false
    }
  });

  zcc.rpc.method('status', async () => {
    const values = await settings.get();
    return { repo: values.repo ?? '' };
  });

  async function configuredRepo() {
    const values = await settings.get();
    const repo = typeof values.repo === 'string' ? values.repo.trim() : '';
    return repo || null;
  }

  function registerKind(kind) {
    zcc.ui.registerMentionProvider({
      id: kind,
      label: kind === 'pr' ? 'GitHub pull requests' : 'GitHub issues',
      triggers: ['@', '#'],
      async search({ query }) {
        const repo = await configuredRepo();
        if (!repo) return [];
        try {
          const entries = await ghJson([
            kind === 'pr' ? 'pr' : 'issue',
            'list',
            '-R',
            repo,
            '--limit',
            '20',
            '--json',
            'number,title,state'
          ]);
          return githubMentionItemsFromList(kind, query, repo, entries);
        } catch {
          return githubMentionFallbackItems(kind, query, repo);
        }
      },
      async resolve(itemId) {
        const repo = await configuredRepo();
        const parsed = parseGithubMentionId(itemId, repo);
        if (!parsed) throw new Error(`invalid GitHub ${kind} id`);
        try {
          const detail = await ghJson(
            [
              kind === 'pr' ? 'pr' : 'issue',
              'view',
              String(parsed.number),
              '-R',
              parsed.repo,
              '--json',
              'number,title,body,state,author,url'
            ],
            15_000
          );
          return {
            context: formatGithubMentionContext({
              kind,
              repo: parsed.repo,
              number: parsed.number,
              title: detail.title,
              state: detail.state,
              author: detail.author?.login,
              url: detail.url,
              body: typeof detail.body === 'string' ? detail.body : ''
            })
          };
        } catch (error) {
          return {
            context: formatGithubMentionContext({
              kind,
              repo: parsed.repo,
              number: parsed.number,
              detailError: error instanceof Error ? error.message : String(error)
            })
          };
        }
      }
    });
  }

  registerKind('issue');
  registerKind('pr');

  zcc.ui?.registerStarter?.({
    id: 'reviews',
    title: 'Catch up on my reviews',
    description: 'Open pull requests that request your review',
    prompt: 'Find the open GitHub pull requests that request my review. For each one, summarize the change, flag risks, and suggest which to review first.',
    icon: 'GitPullRequest',
    sources: ['GitHub'],
    order: 10,
    async signal({ signal }) {
      const entries = await ghJson(
        ['search', 'prs', '--review-requested=@me', '--state=open', '--json', 'number', '--limit', String(REVIEW_LIMIT)],
        3_000,
        signal
      );
      return reviewSignal(entries);
    }
  });
  registerRemoteCredentials(zcc, settings, deps.runGh ?? createGhRunner());
}

/**
 * Hand the local `gh` login to the host as environment for sessions on non-primary machines. The host calls
 * the provider in the background, so nothing here can delay or fail a spawn.
 */
function registerRemoteCredentials(zcc, settings, runGh) {
  let reported = null;
  const report = (reason) => {
    if (reported === reason) return;
    reported = reason;
    zcc.log.info(`gh credentials unavailable (${reason}); nothing is forwarded to remote machines`);
  };
  const credentials = createCredentialSource({
    load: async () => {
      const values = await settings.get();
      const entries = await loadGithubCredentials(runGh, report, {
        commitIdentity: values.machineGitCommitIdentity === true,
        sshRemotes: values.machineGitSshRemotes === true
      });
      if (entries.length > 0 && reported !== null) {
        reported = null;
        zcc.log.info('gh credentials available again');
      }
      return entries;
    },
    onChange: () => refreshRemoteEnvironment(zcc)
  });
  const enabled = async () => (await settings.get()).machineGitCredentialsEnabled === true;
  try {
    zcc.remoteEnvironment.provide(async () => {
      if (!(await enabled())) {
        credentials.clear();
        return [];
      }
      return credentials.current();
    });
  } catch (error) {
    zcc.log.info(`remote machine credentials are off: ${error instanceof Error ? error.message : 'unavailable'}`);
    credentials.dispose();
    return;
  }
  void noticeDefaultOff(zcc, enabled);
  settings.onChange((next) => {
    // Disabling drops what is held at once; any other change rebuilds it with the new options.
    if (next?.machineGitCredentialsEnabled === false) credentials.clear();
    else void credentials.reload();
    refreshRemoteEnvironment(zcc);
  });
  zcc.onDispose(() => credentials.dispose());
}

export const DEFAULT_OFF_NOTICE_KEY = 'notice.machineCredentialsDefaultOff';
export const DEFAULT_OFF_NOTICE =
  "GitHub no longer forwards your GitHub login to your other machines by default. To restore it, open Plugins, choose GitHub, then Settings, and turn on 'Forward the GitHub CLI login to remote machines'.";

/**
 * One-time Inbox notice that forwarding is now off by default. The settings API returns the default for a value
 * that was never saved, so a user who saved "off" on purpose cannot be told apart and also sees this once.
 * Best effort: a missing sdk, no Project or a failed push is logged and never retried until the next start.
 */
async function noticeDefaultOff(zcc, enabled) {
  try {
    if (await enabled()) return;
    if ((await zcc.storage.kv.get(DEFAULT_OFF_NOTICE_KEY)) === true) return;
    const projects = await zcc.sdk.projects.list();
    const projectId = projects?.[0]?.id;
    if (!projectId) return;
    await zcc.sdk.inbox.push({ projectId, comments: DEFAULT_OFF_NOTICE });
    await zcc.storage.kv.set(DEFAULT_OFF_NOTICE_KEY, true);
    zcc.log.info('told the user in the Inbox that remote machine credentials are now off by default');
  } catch (error) {
    try {
      zcc.log.info(`default-off notice not delivered: ${error instanceof Error ? error.message : 'unavailable'}`);
    } catch {
      /* the plugin is shutting down */
    }
  }
}

function refreshRemoteEnvironment(zcc) {
  try {
    zcc.remoteEnvironment.refresh();
  } catch {
    /* the plugin is shutting down */
  }
}
