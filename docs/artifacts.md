# Artifacts

The optional **Artifacts** plugin gives each Project a local library of saved HTML and Markdown. You can save, preview, revise, and export files while signed out. The plugin keeps a copy of every saved version on your Zana server, so the original checkout or thread can go away.

1. Install the **Artifacts** plugin and open a Project. To try the development version, run `pnpm install` at the repository root, then `zcc plugin install ./plugins/artifacts` against the running Zana instance.
2. Open a supported file from a thread. Pick **Artifacts** in **Open with**, then select **Save as artifact**. You can also use **Import file** in the Project’s **Artifacts** tab.
3. Select an artifact and open **Artifact version** to see an older copy. Use **Import revision** to save another file in the same format, or **Export file** to share a copy of the selected version.
4. Ask a supported thread agent to list, save, or revise an artifact using the `artifacts` tool. A file capture uses the active thread and Project as its source.

## Hosted links

When your Connect operator enables hosted Artifacts, export the version you want to share, then open `/artifacts/` on your Connect account origin. Sign in there, choose your exported file, and enter the recipients. The resulting link opens that snapshot even while your Zana server is offline. You can revoke an individual recipient or the link from **Published links**.

Personal publications invite people by email. Organization publications invite named members. An organization admin can add members by Connect account ID, approve a guest mailbox for each member, remove members, and revoke an organization’s links. Members can open an invitation with their account. Guests can open one with an eight-digit code sent to the invited address and can close the page without creating an account.

## Connect configuration

Enable hosted Artifacts with `CONNECT_ARTIFACTS=1`. Set the private S3-compatible bucket and region with `ARTIFACT_S3_BUCKET` and `ARTIFACT_S3_REGION`. Set `ARTIFACT_S3_ENDPOINT` for an alternate HTTPS endpoint. Bind the website process to credentials that can read and write only its `artifacts/` prefix, and configure the `ARTIFACT_SMTP_*` settings so it can send verification codes over TLS. Keep public access to the bucket disabled. A Connect database stores publication metadata, organization membership, revocation and guest verification state. Artifact bytes stay in the bucket.

To offer Google sign-in, provision a Google OAuth **Web application** client for this Connect deployment. Register the exact redirect URI `PUBLIC_BASE_URL` plus `/api/auth/google/callback/`, including the trailing slash. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the Connect website alongside its existing `SESSION_SECRET`. The flow requests the OpenID identity scope. To keep a GitHub-based Connect account, select **Link Google** while signed in to that account. Connect asks for fresh GitHub sign-in and then opens Google to link the second identity to the same account ID.

The plugin accepts UTF-8 HTML and Markdown up to 1 MiB per version. HTML previews are sandboxed. Use self-contained pages with inline scripts and styles when you need interactive previews.
