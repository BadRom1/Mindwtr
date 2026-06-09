# mindwtr-mcp-http

A remote **MCP server over Streamable HTTP** that exposes the Mindwtr tools backed by
a self-hosted **Mindwtr Cloud** instance.

It is a thin, stateless proxy: it reuses the exact same 23 tools as the local stdio
server (`apps/mcp-server`) via the shared `registerMindwtrTools` registration, but
implements the `MindwtrService` contract over the Mindwtr Cloud REST API (`/v1/*`)
instead of SQLite.

```
MCP client ──HTTPS (TLS at edge)──► mcp-http ──http:// (WireGuard private net)──► mindwtr-cloud
   Bearer token ───────────────────────────forwarded verbatim──────────────────────────►
```

## Authentication

Phase 1 uses **transparent Bearer forwarding**. The proxy stores **no secrets**: the
`Authorization: Bearer <token>` sent by the MCP client is forwarded verbatim to the
cloud, which remains the sole authority (same allowlist / token-namespace logic as the
REST API). A request without a bearer token is rejected with `401` + `WWW-Authenticate: Bearer`.

The token you configure in your MCP client **is your Mindwtr Cloud token**.

> OAuth 2.1 (the MCP Authorization spec, required by claude.ai web connectors) is a
> Phase 2 concern. It lives entirely at this proxy's edge — the tools and the
> `MindwtrService` are unaffected.

## Configuration

| Env var | Flag | Default | Notes |
| --- | --- | --- | --- |
| `MINDWTR_CLOUD_URL` | `--cloudUrl` | — (**required**) | Base URL of the Mindwtr Cloud API to proxy. |
| `PORT` | `--port` | `8788` | Port to listen on. |
| `HOST` | `--host` | `0.0.0.0` | Bind address. |
| `MINDWTR_MCP_HTTP_PATH` | `--path` | `/mcp` | Path the MCP endpoint is served on. |
| `MINDWTR_CLOUD_MCP_READONLY` | `--readonly` | `false` | When true, write tools reject with a read-only error. |

`GET /health` returns `{ "ok": true }`.

## Run locally

```bash
MINDWTR_CLOUD_URL=http://localhost:8787 bun run mindwtr:mcp-http -- --port 8788
```

## Deploy on Railway

Deploy as a **second service** alongside `mindwtr-cloud`, pointing at it over the
Railway private network (already WireGuard-encrypted — use `http://`, not `https://`):

- Build: `docker/mcp-http/Dockerfile`
- Healthcheck path: `/health`
- Variables: `MINDWTR_CLOUD_URL=http://mindwtr-cloud.railway.internal:8787`

The public domain Railway assigns terminates TLS at the edge, so clients connect over
`https://`.

## Connect a client

Claude Code / Claude Desktop (static Bearer header):

```bash
claude mcp add --transport http mindwtr-cloud https://<your-mcp-http-domain>/mcp \
  --header "Authorization: Bearer <your-mindwtr-cloud-token>"
```

## Known limitations (Phase 1)

- **`mindwtr_restore_task` is unsupported** — the Mindwtr Cloud REST API has no restore
  endpoint, so the tool rejects with a clear error. Use the local stdio server to restore.
- **`mindwtr_list_tasks`** filters by `projectId` / due-date range and sorts client-side
  (the REST list endpoint does not support them server-side). It sweeps up to a safety
  cap (default 50k tasks) and logs to stderr if that cap is hit before filtering.
- Soft-delete tools (`delete_task` / `delete_project` / `delete_section` / `delete_area`)
  fetch the entity before deleting so they can echo what was removed, since the REST
  `DELETE` returns only `{ ok: true }`.
