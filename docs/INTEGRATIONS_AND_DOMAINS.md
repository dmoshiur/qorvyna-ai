# QORVYNA connections and custom domains

## Application connections

The Chat composer opens a compact app picker. Its connected-state rows reflect the signed-in user's actual connector status; connected Activepieces MCP and GitHub rows can be disconnected from the switch. The app catalog is synchronized from the self-hosted Activepieces `/api/v1/pieces` catalog and uses each piece's provider `logoUrl`. Refresh it with `npm run sync:activepieces-catalog` when Activepieces is running.

The current integration boundary is:

- **Activepieces MCP:** user OAuth connection, encrypted per-user OAuth state, live MCP tool discovery, and explicit approval before write-capable tool execution. Catalog entries link to Activepieces Connections, where the user must create and authorize each app connection. The Activepieces MCP “Connected” status means its MCP tools are linked; it does not mean any particular app credential exists. This instance currently has no app connections, so its catalog rows are setup links, not connected services.
- **QORVYNA Projects:** built-in, owner-scoped read-only project file access.
- **GitHub MCP:** optional, policy-gated read-only remote file connector; its live connection depends on account state and deployment configuration.
- **Google Drive and Gmail:** connector descriptors exist, but actual use requires OAuth credentials, user consent, and deployment flags. Do not present these as connected when their status is setup-needed, disabled, or not-connected.
- **Vercel:** users can open the Vercel connector through Activepieces Connections and authorize their own account there. Server-side Vercel deploy endpoints use the platform token (`VERCEL_TOKEN`) and do not silently switch to a user's Activepieces credential. When that server token is absent, report server deploy as unavailable instead of claiming a fallback. As checked 2026-12-14, the local QORVYNA `.env.local` has no `VERCEL_TOKEN`; a platform-admin must configure it before server-side deployments can be relied on.
- **Admin token usage:** the dashboard groups provider-reported input/output token counts by day, ISO week, or month. It reads the latest 500 AI gateway log rows. Providers that omit token usage are shown as unreported rather than estimated as zero, so this view is a recent sample and is not a billing ledger or a complete historical monthly total.

The catalog count must not be described as the number of independently connected or verified app credentials. Demonstrate a third-party app only after connecting it in Activepieces and confirming a real tool result in QORVYNA. Activepieces' embedded `connect({pieceName})` dialog is an Enterprise embedding feature; QORVYNA currently uses the self-hosted Connections UI instead.

## Custom-domain provisioning

Current `addDomain` behavior in `src/lib/deploy/firestore-provider.ts` validates the host, stores a pending Firestore mapping, and returns manual DNS instructions. **It does not call the Cloudflare DNS API or create records.** The instructions require a CNAME to `QORVYNA_TUNNEL_CNAME_TARGET` plus a `_qorvyna.<hostname>` TXT challenge. Verification checks that TXT record and then probes `https://<hostname>/`; the request is considered live only after the hostname reaches a published site.

The request handler in `src/app/domain/[hostname]/[[...path]]/route.ts` serves a hostname only when Cloudflare routes it to QORVYNA and an active `hosted_domains` mapping points to a live project. DNS ownership alone cannot make an unpublished or unreachable project deploy.

For automatic DNS creation, implement a server-side Cloudflare DNS provider with a scoped token that has Zone Read and DNS Edit on the selected zone, a configured zone ID, idempotent CNAME/TXT create-or-update operations, and safe cleanup on disconnect. Never send the API token to a browser. The current environment has a Cloudflare API token configured, but no `CLOUDFLARE_ZONE_ID`; a read-only token/zone probe did not succeed. Do not claim DNS provisioning is configured until the token, scope, zone, tunnel ingress, and an end-to-end hostname are verified.
