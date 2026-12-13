# QORVYNA app connections and GitHub

## App connections

The **+** button in chat opens **Apps**. The list shows the five registered
connections with short names: Activepieces, Projects, GitHub, Drive, and Gmail.
Search the Activepieces catalog to find an app. If Activepieces is not linked,
Connect first starts the QORVYNA OAuth link. After it returns, choose Connect
beside the app again to open Activepieces' account setup. Once linked, enabled
tools are discovered live. A write action still shows its arguments and requires
approval before it runs.

The catalog is not a claim that every listed app has a first-party QORVYNA OAuth
connector. Activepieces owns each third-party connection and its available
actions. Google Drive and Gmail stay marked **Not set up** until their OAuth
credentials and consent flow are configured. QORVYNA Projects is an owner-scoped,
read-only connector.

## GitHub connect, pull, and push

The GitHub row reflects the user's encrypted GitHub account connection, not the
separate optional read-only GitHub Remote MCP switch. Connect uses GitHub OAuth
and returns to the Agent GitHub workspace. The GitHub row's Open action also
opens that workspace after connection. In Agent mode, the user can import an accessible
repository or select a project, review the generated file diff, and choose one
of two write paths:

- **Push to branch** creates one commit on the selected branch.
- **Create Pull Request** commits to a separate branch and opens a PR.

Both write paths require a fresh server-signed review token bound to the user,
repository, branch, file digest, and remote HEAD. The server checks write access,
rejects sensitive/binary files, consumes the review token once, compares the
remote HEAD before writing, rate-limits requests, and records metadata-only audit
events. A changed or stale remote branch requires a new preview. Imported code is
untrusted and should be inspected before running it.

## Verification boundaries

GitHub OAuth, repository import, commit push, and PR creation still require a
configured OAuth client, a signed-in GitHub account, repository permissions, and
live provider verification. Unit/type checks do not prove a real remote write.
No deployment or GitHub write is claimed from code inspection alone.

Implementation: `src/components/mcp/mcp-connectors-panel.tsx`,
`src/components/github-connection.tsx`, `src/lib/server/mcp/registry.ts`,
`src/lib/server/github.ts`, `src/app/api/github/connect/route.ts`,
`src/app/api/github/preview/route.ts`, `src/app/api/github/push/route.ts`,
`src/app/api/github/pull-requests/push/route.ts`.
