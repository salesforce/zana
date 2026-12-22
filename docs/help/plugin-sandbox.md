# Plugin sandbox

Zana runs each plugin's background code in a protected area (a sandbox). A plugin can read and write its own folder and nothing else unless its page lists more under **Sandbox access**. On macOS and Linux the sandbox is on by default.

## "Plugins are turned off on this computer"

Zana posts this Inbox notice once per launch when your system won't let it start the sandbox. Zana does not run plugins without protection on its own, so the affected plugins stay off. Everything else works.

### Linux

On Ubuntu 24.04 and similar, a security setting blocks the sandbox. Run this once in a terminal, then restart Zana:

```
sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0
```

If you don't have admin rights, send the notice to your IT admin. To keep the change after a reboot, they can add the same setting under `/etc/sysctl.d/`. Other causes: `bubblewrap` (`/usr/bin/bwrap`) is not installed, SELinux blocks user namespaces, or Zana runs inside a container with the default seccomp profile. The last line of the notice shows the exact error.

### macOS

The system tool `/usr/bin/sandbox-exec` is missing or blocked. Contact your IT admin.

### Windows

Windows has no sandbox yet. Plugins run as before, and the Plugins hub shows the sandbox as unavailable.

## Turn the sandbox off (not recommended)

Only do this if you trust every plugin you have installed. Either set the environment variable before starting Zana:

```
ZCC_PLUGIN_SANDBOX=off
```

or add `"pluginSandbox": "off"` to Zana's `config.json` in your data folder (`~/.zcc` by default). Restart Zana. Plugins cannot change this setting, and there is no switch in Settings on purpose.

## "Not sandboxed: runs programs you choose"

Plugins that start programs you choose, such as agent CLI providers, browser automation, storage retention and the herdr preview, can't be confined by a fixed profile. The plugin's page says what each one does and why.
