# Install a bot owner on a remote machine

An autonomous bot needs a scheduler on the computer where it works. The **bot owner** runs Zana’s server, execution daemon and Bots plugin together under your account on that machine. One installation can serve several bots and Projects. The desktop can disconnect while the owner continues to run.

## Before installation

- Choose a persistent, trusted Linux or macOS machine. Connect it in Zana and register each remote checkout as a Project. The machine must be running for work to happen. A suspended or deleted workspace cannot run a check.
- Use a **separate trusted Zana source checkout** with the same feature version as your desktop. Use the Node 22 version pinned by the repository, its pinned pnpm version and dependencies installed for the remote operating system. Keep Zana’s source and the bot’s Projects in separate directories. Do not let a bot manage its own service installation.
- Install and sign in to the provider CLI on the remote machine. The default is Codex. The owner uses the remote account’s home and standard executable locations, including `~/.local/bin`. It does not copy your desktop’s credentials, provider configuration, plugins or environment. Desktop-only tools may be unavailable.
- Keep the owner directory, Projects and provider login on persistent storage. A Salesforce Workspace uses the same owner protocol as other machines. Workspace power, SSH access and Salesforce sign-in are managed separately.

## Prepare the trusted checkout

Run these commands on the remote machine, **from the trusted Zana repository root**. The first step installs development dependencies and may require network access. Do this only during setup or an intentional upgrade.

```sh
pnpm install --frozen-lockfile
node scripts/ensure-better-sqlite3.mjs
node plugins/bots/src/helper/generate-catalog.mjs
node --import tsx scripts/build-plugin-hosts.mjs
```

## Install and start

Choose the exact checkout paths authorized to run bot work. Use absolute paths and repeat `--project` for additional locations. Register all the paths you need on the first installation. The supervisor binds each path to its filesystem identity. It refuses to replace an existing installation or silently follow a different checkout at the same path.

```sh
node scripts/bot-owner.mjs install --project "$HOME/work/core" --provider codex
node scripts/bot-owner.mjs start
node scripts/bot-owner.mjs status
```

You can repeat `--provider` to include other reviewed provider bundles. The options are `codex`, `claude-code`, `acp` and `pi`. Preparing a provider bundle does not sign you in or verify a paid model turn.

Wait for **ready** before linking your bot in Zana. A connected machine alone cannot confirm that the owner, daemon and bot API are ready. The installation creates a private `~/.zcc-bot-owner` directory. It contains the service identity, allowlist, registered Project IDs, database, staged plugins, a local control socket and bounded stop diagnostics. Protect this directory like your conversation history. Never publish it or forward the owner’s private HTTP port.

## Start after reboot

The default startup mode is manual. Choose **one** of these installation alternatives instead of the manual install above to opt into a user service.

| Machine | Installation command |
| --- | --- |
| Linux with an available systemd user manager | `node scripts/bot-owner.mjs install --project "$HOME/work/core" --startup systemd` |
| macOS with a logged-in desktop user | `node scripts/bot-owner.mjs install --project "$HOME/work/core" --startup launchd` |

The service starts after your user manager starts. On Linux that may require logging in, unless the machine administrator has configured a user manager that stays active without a session. A macOS LaunchAgent starts at login. A workspace without a user service manager can use its approved startup hook to run `node scripts/bot-owner.mjs serve` in the foreground from the trusted repository. Use only one supervisor.

## Recover safely

- **Disconnected monitor.** Reconnect the machine using its existing Zana enrollment. The owner can keep working during a desktop outage. Wait for the monitor to sync.
- **Stopped service.** Choose **Relaunch service** after the machine becomes reachable, or run `node scripts/bot-owner.mjs relaunch` on the machine. This starts the existing owner and leaves a healthy service alone. It cannot power on a stopped machine. A recent crash can leave a short-lived startup lock.
- **Planned maintenance.** Wait for active work to finish. Run `node scripts/bot-owner.mjs stop`, then `node scripts/bot-owner.mjs start` after maintenance. Stopping the service affects every bot using this installation.
- **Interrupted work.** Check the saved run and its outputs before deciding to retry. A service restart cannot establish whether an external operation already completed.
- **Replaced checkout, machine or disk.** Restore the original authorized installation and checkout from a trusted backup where possible. A new installation has a new identity. Reconnect and authorize the new binding explicitly.

If startup fails, check `status`, confirm the original directories and provider bundles exist, and inspect `~/.zcc-bot-owner/last-stop.json`. A manual installation can also run `node scripts/bot-owner.mjs serve` in the foreground while stopped. Avoid sharing data files, enrollment keys or provider login details in diagnostics.
