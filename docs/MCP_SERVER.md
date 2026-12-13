# QORVYNA built-in MCP server

QORVYNA exposes a read-only Model Context Protocol server at `/api/mcp` using
the official TypeScript SDK and stateless Streamable HTTP JSON-RPC. It currently
provides `qorvyna_search_knowledge`, which searches trusted curated documents,
active safety articles, lessons, and reporting resources. Results retain source,
trust, and retrieval metadata. The server cannot modify projects, accounts, or
application records.

## Configure

Set `QORVYNA_MCP_SERVER_TOKEN` to a unique random secret of at least 32
characters in the server's private environment. Never place it in client-side
code or a public repository. Restart the Node.js service after setting it.

An MCP client connects to `https://qorvyna.online/api/mcp` with
`Authorization: Bearer <token>`. The endpoint accepts JSON Streamable HTTP
requests, limits request bodies, checks the host/origin, and rejects unauthenticated
requests. It has no session state. GET-based server-initiated event streams and
stateful MCP sessions are intentionally not enabled.

If the token or Supabase-backed application store is unavailable, the endpoint
reports a configuration/storage error and does not return fabricated results.
