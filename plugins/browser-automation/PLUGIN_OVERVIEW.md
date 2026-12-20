Run persistent browser scripts from a thread on the desktop app or an enrolled host.

## What you get

- Thread-owned desktop browser sessions (DevBrowser) and local headless sessions.
- Shared desktop sign-ins, page capture and CDP access to the tabs under the session’s control.
- A live inline preview of local headless sessions that expands into a lightbox.
- The `zcc browser` command for the same lifecycle.

## How it works

Desktop tabs share the same sign-ins across threads, including cookies imported in Settings. Each thread controls only its own leased tabs. Local headless sessions start with a separate, empty profile.

## Requirements

Desktop BrowserView support for in-app sessions. Isolated product-server launches cannot drive the desktop browser.
