# Prepare a managed image and machine size

Use `services/remote-compute/images.ts` from an independent operator terminal on the controller host. It prepares **two settings for an existing Modal target**: `image` and `size`. It never edits controller configuration, starts a machine, publishes a name or deletes images. With no flags it runs offline, without account keys or the Modal SDK.

## Choose a reusable image and size

Use Node 22 and the source checkout with its dependencies. Start with a [configured managed target](remote-work-controller.md#prepare-the-server-and-image), such as `check`. In its controller directory, put a separate `images.json` beside `config.json`. Use the controller account, a canonical absolute directory (mode `0700`) and private regular files (mode `0600`, no links). Never use a checkout supplied by a job as this directory.

```json
{
  "version": 1,
  "images": [
    { "name": "stable", "imageId": "im-REPLACE" },
    { "name": "candidate", "modalName": "review-runtime:v2" },
    { "name": "rebuild", "dockerfile": "Dockerfile.review" }
  ]
}
```

Replace the examples with reviewed values. Use 1–64 unique names and one source per entry. Reuse an entry across targets only when the target account has access. Use durable base images, **not** machine snapshots that may expire or be deleted.

Pick any of the controller's existing sizes independently. These are machine CPU cores and memory in MiB, not the builder's resources or a build spending cap.

| Size | CPU | Memory (MiB) |
| --- | ---: | ---: |
| `micro` | 0.5 | 1024 |
| `small` | 1 | 2048 |
| `medium` | 2 | 4096 |
| `large` | 4 | 8192 |
| `xl` | 8 | 16384 |

```sh
root=/var/lib/zana-remote
prepare() { node --import tsx services/remote-compute/images.ts "$root" "$@"; }
prepare check stable medium
prepare check candidate small
```

An `imageId` produces `status: resolved` immediately. This checks syntax, not availability. A published name or Dockerfile produces `status: planned` only; **no usable settings** are returned until resolution succeeds. Errors exit nonzero.

## Resolve a published name

For network operations, install the controller's separately pinned `modal@0.12.0` under `.tmp/modal-adapter` as described in the [controller guide](remote-work-controller.md). The CLI uses only the target's `account-<account>.key` for authentication and the default Modal environment, not your personal Modal profile, source key, model Secret or operator key. It refuses network operations inside Zana sessions.

```sh
prepare check candidate small --resolve-modal
```

This reads an existing `name:tag` without building. Environment prefixes are not supported. [Published names can change](https://modal.com/docs/guide/named-images); review the returned `im-…` ID. Record that ID as an `imageId` preset for repeatable offline selection.

## Build a reviewed Dockerfile

Place `Dockerfile` or `Dockerfile.<suffix>` directly beside `images.json` (suffix: 1–64 letters, digits, hyphens or underscores). Example template, **not a ready-to-run image**:

```dockerfile
FROM docker.io/library/node@sha256:REPLACE_WITH_64_LOWERCASE_HEX_DIGITS
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates git gzip tar
RUN npm install -g @example/agent@1.2.3
```

Use a trusted public Linux base pinned by digest and replace the example package and version with your approved agent. Verify Node 22, Git, agent startup and all other [bootstrap prerequisites](remote-work-controller.md#prepare-the-server-and-image) separately. The parser accepts printable ASCII with LF or CRLF, at most 32 KiB, blank lines and full-line comments. Use exactly one `FROM` without a tag, then up to 24 single-line installs (2,048 characters each) in the exact forms shown. The npm form takes one scoped or unscoped package at a numeric `major.minor.patch` version. No arbitrary shell commands, build context, `COPY`, `ADD`, `ARG`, `ENV`, mounts, continuations or additional stages.

```sh
prepare check rebuild medium
```

Review the private file and independently compare `shasum -a 256 "$root/Dockerfile.review"` with the plan's `sha256`. It covers the exact file bytes, including comments and line endings. Verify the existing target account and app and set provider spending limits. **The next command can incur build and storage charges.** Packages and the base image may execute code and use the network; the machine's runtime network policy does not protect builds. Never embed secrets. Only after review, supply the exact digest:

```sh
prepare check rebuild medium --confirm-paid-modal REVIEWED_SHA256
```

The CLI uses the existing app only. It calls [Modal's JavaScript image API](https://modal.com/docs/sdk/js/latest/Image) with `fromRegistry`, one `dockerfileCommands` layer per install and `build`. It leaves `forceBuild` off so [Modal can reuse unchanged layers](https://github.com/modal-labs/modal-client/blob/main/js/src/image.ts). Cache hits are not guaranteed or reported. Neither a matching recipe hash nor a cached layer guarantees up-to-date packages. There is no local cache, Docker fallback or automatic upload of local files. After failure, interruption or the ten-minute client deadline, check provider inventory and costs before retrying: remote work may continue.

## Apply the result separately

For `status: resolved`, review the `settings` fragment, for example `{"image":"im-REPLACE","size":"medium"}`. Merge only those two strings into the selected target's existing `settings` during a controlled rollout. Do not replace the full settings object or copy `capacity` into it. Freeze admission, drain work and release retained machines under the old configuration first. A changed binding can invalidate grants and prevent recovery. Restart the controller, re-pair against the new revision and run the [controller preflight](remote-work-controller.md) before launching paid work.

Offline check: `pnpm exec vitest run services/remote-compute/images.test.ts`. The additional pinned SDK check runs when it is installed and uses in-memory services, never a live client.
