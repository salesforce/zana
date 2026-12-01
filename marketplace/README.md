# Official Zana plugin marketplace

Pointer-only catalog for first-party plugin discovery. Refresh never executes
plugin code. Registered bundled plugins install from the current Zana release;
the catalog cannot override their reserved identities with Git/npm code.
Independent entries resolve their `source.git` or `source.npm`.

This registry is the **source of truth** for the public feed served at
`/marketplace/v1/marketplace.json` on the Zana website.

## Layout

| Path | Role |
| --- | --- |
| `marketplace.base.json` | Marketplace identity (`name: official`, display name, description) |
| `entries/<plugin-id>.json` | One listing per official plugin |
| `schema/marketplace.schema.json` | JSON Schema for the built manifest |
| `scripts/build.mjs` | Validates entries and writes the built feed |
| `marketplace.json` | Built manifest (also copied to `website/content/marketplace/`) |

## Add or update an official listing

1. Ensure the plugin lives under `plugins/<id>/` (or point `source` at the real install location).
2. Add or edit `entries/<id>.json`. The file name stem must equal the entry `id`.
3. Run the build:

```bash
node marketplace/scripts/build.mjs
# or
npm run build --prefix marketplace
```

4. Commit the entry file **and** the regenerated:

- `marketplace/marketplace.json`
- `website/content/marketplace/marketplace.json`

Website `predev` / `prebuild` also run this build. CI runs
`node marketplace/scripts/build.mjs --check`, which validates the schema and
fails the PR when either committed catalog is stale.

### When a listing goes live

The website serves `/marketplace/v1/marketplace.json` (and the older
`/plugins/index.json` alias) from
`https://raw.githubusercontent.com/salesforce/zana/main/marketplace/marketplace.json`,
cached for five minutes. A merge to `main` reaches users within minutes; no
website redeploy is needed. If GitHub fails or serves an invalid catalog, the
site keeps the last good copy, then the copy bundled in the image. Set
`MARKETPLACE_UPSTREAM_URL` to another https URL, or `off` to serve only the
bundled copy.

This updates listing metadata. Bundled plugin code reaches users in a Zana app
release. See [plugin update policy](../docs/extensions.md#updates).

### Entry shape

```json
{
  "id": "memory",
  "displayName": "Memory",
  "description": "Short summary for the browse list.",
  "overview": "Optional longer markdown for the detail pane.",
  "icon": { "lucide": "Brain" },
  "tags": ["official"],
  "author": {
    "name": "Zana",
    "github": "salesforce",
    "url": "https://github.com/salesforce/zana"
  },
  "source": {
    "git": {
      "url": "https://github.com/salesforce/zana",
      "subdir": "plugins/memory",
      "ref": "HEAD"
    }
  }
}
```

Use `source.npm` (`package` + `range`) when the installable package is on npm instead of this monorepo.

## Consume the feed

```bash
zcc marketplace add https://<PUBLIC_BASE_URL>/marketplace/v1/marketplace.json
zcc plugin install memory
```

Desktop builds seed the official catalog from the public HTTPS feed
(`https://zcc-7808c5bc8f3d.herokuapp.com/marketplace/v1/marketplace.json`)
unless `ZCC_OFFICIAL_MARKETPLACE_URL` overrides or disables it (`off` / `0`).

## Tests

```bash
npm test --prefix marketplace
```

## View templates

A marketplace can publish `view-profiles.json` beside its plugin index. Git, HTTPS, and local directory catalogs use the same file. The official catalog includes three working examples in [view-profiles.json](view-profiles.json). Run the marketplace build when publishing an official template to refresh the website copy.

The sidecar has `schemaVersion: 1` and up to 32 `profiles`. Give each template a stable `id`, a numeric `major.minor.patch` version, a name, and a description. Set `provider` to `engineering` or a registered `pluginId/panelId`. List required plugins in `requires`, order the sidebar in `destinations`, select a visible destination for `home`, and set `showContext`. Each destination has an ID, optional display label, and visibility. Choose provider destination IDs or supported shared IDs such as `app:inbox`.

In Plugins → Browse → Views, choose **Export a view** to download a portable sidecar from an existing layout. Pick an ID, a version, and a description before adding the file to your catalog.

Installing a template creates an editable local view. Dependencies use the ordinary Plugins installation flow. Connection choices, records, tabs, and thread content stay local. Publish a higher version under the same ID to offer it as a new copy alongside a user's existing layout.

View templates can suggest up to twelve bots in an optional [profile-bot-suggestions.json](profile-bot-suggestions.json) companion. Each entry names an exact view template ID and version. Each suggestion carries the contributor plugin ID, its stable template key and a display label. The installer looks up those keys in the recipient's bot directory and lets them select which local bots to pin. Bot creation and schedules are managed separately. A missing or invalid companion leaves layout installation available.

Use **Download bot suggestions** in the view export dialog for pinned bots with a portable template key. Publish the companion and layout together with matching versions. Local bot IDs, custom bot names, connections and Project bindings stay on the exporting device.
