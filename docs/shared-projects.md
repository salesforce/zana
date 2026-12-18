# Organizations and shared Project files

Open **Organizations and shared Projects** on your Zana Connect account page. From a connected desktop, open **Settings → Remote access → Shared Projects**. A shared Project gives people a place to publish files, review a particular version and browse folders someone has linked from a paired Zana server. Team members use their own Connect accounts.

## Share from the desktop Projects sidebar

Project and file access alone never grants remote execution. On a private deployment, a Project manager and controller operator can separately enable [shared remote agent work](help/remote-work-controller.md#work-with-a-teammate). This experimental CLI workflow has distinct review and run permissions. It does not publish your existing Threads. To preserve caches between drivers, use a new [dedicated team machine](help/remote-work-controller.md#pass-a-dedicated-team-machine-to-a-teammate) with separate operator approval. Ordinary handoffs transfer a patch, not the filesystem.

Sign in with the account button in the desktop sidebar. Open the menu on an existing Project and choose **Share project…**. Choose an organization and optionally a teammate. The Project keeps its threads and gains an **Assets** row. Sharing publishes the Project name and the files you choose. A checkout, terminal, and thread retain their existing access rules.

To start with documents alone, choose **New shared project** (the **+** beside **Shared with me**). Teammates open **Projects → Shared with me → Project name → Assets** on their own desktop. This works without a local folder or the publisher's computer being online.

Click the chevron beside **Shared with me** to collapse or expand the list.

Use **Upload file** in Assets, or select a file link in a thread reply to open its preview and choose **Add to Assets**. This also works for files saved to that thread's storage. Adding a file from the preview publishes a snapshot. Select a published file to open its version history and review it in Connect. To replace an existing file, use **Publish a new version** there. **Manage access** opens the Project's named grants and visibility controls.

On a private deployment, each teammate can [link their own Projects on multiple installations](help/remote-work-controller.md#link-your-own-projects-on-two-installations) for the team CLI. These private links leave the desktop Assets publisher unchanged.

## Use shared files from an agent

In **Project access → Agent access**, a Project manager can create a named key with **Read files** or **Read, publish, and comment**. Give the key to the intended agent through its secret environment as `ZCC_ASSET_TOKEN`. Connect shows the secret once. Keys last 30 days. A manager can revoke a key from the same panel. Removing the issuer’s management access also revokes their keys.

```sh
zcc assets project --json
zcc assets list --directory sales --json
zcc assets history <file-id> --json
zcc assets download <file-id> --version 1 --out ./brief.pdf
zcc assets publish ./proposal.pdf --path sales/proposal.pdf --json
zcc assets revise <file-id> ./proposal.pdf --expected-version 1 --json
zcc assets comment <file-id> --version 2 --body "Reviewed the updated pricing"
```

A key grants file access to one Project. It works with the desktop offline and gives each agent its own author ID in version history and comments. Downloads verify the saved file’s SHA-256. If another teammate published first, inspect the latest version before revising. For self-hosted Connect, supply the issuing deployment’s HTTPS origin as `ZCC_ASSET_ORIGIN`. Run `zcc guide assets` for the full command list.

## Invite teammates and choose access

1. Create an organization. You become its first Owner. A teammate can find their Connect account ID on the shared Projects page.
2. In the organization's **People** view, invite that account and choose a role. The recipient opens **Organizations and shared Projects** in their own account to accept or decline. An invitation expires after seven days. An organization manager can cancel a pending invitation.
3. In **Projects**, choose **New Project**. **Private** shares it with the people and teams you select. **Organization** makes it accessible to everyone in the organization, including members who join later. Change visibility and grants from **Project access**.
4. Use the **Organization** selector to switch memberships. **Projects** shows the Projects you can open, and **People** lists organization members and their roles. A copied file link opens the specified Project and checks the signed-in reader's current access.

| Organization role | What the member can do |
| --- | --- |
| Owner | Manage membership and roles, including other Owners. The organization retains at least one Owner. |
| Admin | Invite and manage non-Owner members, manage teams, and administer organization-visible Projects and private Projects shared with them individually. |
| Operator | Create Projects, publish files and comment on file versions in Projects they can open. Manage sharing for Projects they create or take over. |
| Viewer | Open accessible Projects, read version history and comments, browse linked folders, and download files. |

Owners and Admins can also create Projects and publish files. A private Project requires either an individual grant or membership in a team that has access. Private Project administration requires an individual grant and an eligible organization role. Sharing a Project grants access to its shared content. Computer pairing, terminals, agent runs and local checkout writes retain their separate permissions.

## Teams and Project sharing

Organization Owners and Admins can create a team in **Teams**, add organization members, and appoint team leads. A Viewer can join a team as a member. An Operator, Admin, or Owner can serve as a lead.

### Team Assets

Open your organization’s **Teams** view, select a team you belong to, and choose **Assets**. Teammates can use it to share files directly, including handoff notes, design exports, and release checklists. Members can download files and open links to specific revisions. The organization role determines who can publish new files or revisions and leave comments.

Team Assets follow the current roster. Use **Project access** on a shared Project for a different audience. Deleting a team deletes its Assets and revokes its grants to other Projects. The files in those Projects are kept.

### Share a Project with a team

Open a Project’s **Project access** view and use **Team sharing** to select a team and grant a permission.

| Team permission | What it grants |
| --- | --- |
| Access | Current team members can open the Project. Each person’s organization role determines whether they can publish changes. |
| Access and manage sharing | Eligible team leads can also grant and revoke basic access for other teams on this Project. |

Project managers control visibility, individual grants, sharing delegations, agent keys, and linked folders. Team grants follow the current roster, including people added after the grant. Organization Owners and Admins control that roster. Removing a teammate, revoking a grant, or deleting the team removes the access that came from it. Access granted through another team, an individual grant, or organization-wide visibility still applies. Use individual grants for a fixed set of recipients.

## Publish a version for review

In a Project's **Files** view choose **Upload a file**. Keep its name or enter a relative destination such as `releases/demo.zip`. You can publish a single source file, a full-stack source archive, an image, a PDF, or an exported HTML or Markdown artifact. Export a local task attachment or artifact to share it through the same flow.

Open a file to download it, preview supported text, copy a link to its selected version, or leave a review comment. Paste the version link into a Task comment when a review or assignment depends on those exact bytes. **Publish a new version** keeps earlier downloads and discussions available. A concurrent publication prompts the writer to refresh before replacing the current version. An optional HTTPS preview URL opens the running app at its own host with that host's access rules.

Connect keeps saved versions available when the original computer is offline. The upload form shows your deployment’s file limit. With large-file storage enabled, the default is **100 MiB per version** and **1 GiB across all versions in a Project**. Files up to 4 MiB are saved in the database. Larger files upload directly to private object storage. The form shows transfer progress and lets you cancel during preparation or transfer, or retry after an interruption. Connect checks the size, SHA-256 checksum, current write access and expected revision before publishing the version.

A Project holds up to 256 files and a file holds up to 32 versions. On a database-only deployment the limits are 4 MiB per version and 64 MiB per Project. A Project manager can remove a file and its history. Removing a person's access stops future reads, including through copied links. A person who already downloaded a file keeps that copy.

## Link a live folder from a Zana server

A Project manager can choose a paired server they own, one of its registered Projects, and a top-level folder to share. Choose a folder intended for your teammates. New and changed files under it become available as the checkout changes. Readers can browse subfolders, download supported files or copy a live file link. The server and its execution machine must be reachable. Live downloads support files up to 4 MiB. The Project browser skips hidden entries and selected dependency and build directories, and lists up to 2,000 entries per folder. You can upload a build output directly as a saved file.

Use **Save version to Project files** on a live file to review an exact copy and comment on it even after the source computer goes offline. **Unlink** ends live access to the folder. Saved versions remain in the Project until a manager removes them. Removing the publisher's Project management access also removes their folder grant.

## Deployment

Use the same Connect deployment as your accounts, with its database migrations applied. The Connect database holds organizations, grants, paths, version metadata, small files and upload reservations. Each download checks Project access in Connect. Large files stream through the server to the authorized reader. Live folders additionally require the updated Zana product server, an enrolled execution machine, and the Connect front door that serves the server's active tunnel. The standalone Next development site can serve saved files without that tunnel. Existing personal Projects and artifact publication groups keep their original membership and sharing scope.

### Enable large saved files on Heroku

1. Deploy the updated Connect server and website to every dyno, allowing the additive database migration to finish. Existing saved files and version links continue to work. Enable storage after all dynos run this release. Once a Project has external revisions, keep the bucket and use a server version that supports them.
2. Create a private general-purpose Amazon S3 bucket with Block Public Access enabled. Give the Connect service credentials for `s3:PutObject`, `s3:GetObject`, `s3:PutObjectTagging` and `s3:DeleteObject` on `arn:aws:s3:::YOUR_BUCKET/project-files/*`. The deployment uses the standard AWS SDK credential chain. Set any required KMS key permissions when using a customer-managed encryption key. Keep credentials on the server.
3. Configure bucket CORS for the exact HTTPS origin of the signed-in Connect website. For example, a deployment at `https://zana-ide.com` uses the policy below. Substitute your origin before applying it.
4. Add a bucket lifecycle expiration rule with **both** prefix `project-files/` and object tag `zana-state=pending`, expiring pending objects after two days. Each signed URL allows 15 minutes to start a PUT. A reservation allows up to 24 hours to finish the transfer and publish its version. Retrying an interrupted transfer can send the file again, while retrying after the transfer was acknowledged can finish publication without resending the bytes. Connect tags a verified object as published before recording its version. The hosted process periodically deletes abandoned and removed objects and retries on failure. The lifecycle rule also expires a PUT that finishes after cleanup. On a versioned bucket configure an appropriate noncurrent-version expiration policy for the prefix to reclaim storage after deletions.
5. Set the following Heroku config vars. Configure the same values and credentials on every Connect dyno. S3-compatible providers must support signed conditional PUT, SHA-256 checksums on PUT, HEAD and GET, and object tagging. A bucket can serve several Projects. Connect assigns each upload a unique key under its Project ID.

| Config var | Value |
| --- | --- |
| `PROJECT_FILES_USE_BUCKETEER` | Set to `1` to use the Heroku Bucketeer attachment. Connect reads its bucket, region and credentials directly from the add-on. |
| `PROJECT_FILES_S3_BUCKET` | Private bucket name when configuring your own S3 storage |
| `PROJECT_FILES_S3_REGION` | Bucket region for your own S3 storage |
| `PROJECT_FILES_S3_ENDPOINT` | Optional HTTPS endpoint for an S3-compatible provider. AWS S3 uses its regional endpoint by default. |
| `PROJECT_FILES_MAX_FILE_MIB` | Optional whole MiB per version, default 100, maximum 2047 |
| `PROJECT_FILES_MAX_PROJECT_MIB` | Optional whole MiB across versions and reservations, default 1024, at least the file limit |

```json
[
  {
    "AllowedOrigins": ["https://zana-ide.com"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["content-type", "if-none-match", "x-amz-checksum-sha256", "x-amz-tagging"],
    "MaxAgeSeconds": 300
  }
]
```

Organization and Project permissions apply to small and large files alike. The browser receives a short-lived PUT URL bound to one object, size and checksum. Anyone opening a saved link signs in with their own account. The bucket needs no public-read policy. Cancellation holds the reservation for up to 15 more minutes to account for an already issued URL. Removed large revisions can count toward the Project quota until cleanup runs. Back up the database and bucket together. [Amazon S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)

To check the invitation, file review and revocation flow locally, run `node --test website/scripts/shared-projects-browser.mjs` from the repository root. The check uses two isolated browser sessions and a temporary SQLite database. Use a Node runtime compatible with the installed SQLite addon and an installed Playwright Chromium or Chrome browser.

To test the installed-style agent CLI against the website, build it with `pnpm run build:cli` and set `ZCC_CONNECT_TEST_ASSET_CLI=1` when running the browser check. This issues read and write keys in the UI and tests both through the executable. Combine both flags to include a 100 MiB CLI revision and download.

To include a full 100 MiB upload, download, checksum and access revocation through two browser sessions, run `ZCC_CONNECT_TEST_LARGE_FILES=1 node --test website/scripts/shared-projects-browser.mjs`. This opt-in check requires Docker and the cached image `minio/minio@sha256:14cea493d9a34af32f524e538b8346cf79f3321eff8e708c1e2960462bd8936e`. It creates and removes a disposable loopback object store with generated test credentials.
