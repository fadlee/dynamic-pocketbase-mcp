# dynamic-pocketbase-mcp

Dynamic Model Context Protocol (MCP) server for PocketBase. Connect your AI client once, then manage collections and records in any PocketBase project using runtime tools.

## Why this server is different

Many PocketBase MCP servers are static: they hardcode collection-specific behavior or require custom tool definitions per schema.

`dynamic-pocketbase-mcp` is dynamic:
- Uses collection-agnostic tools (`list_collections`, `list_records`, `create_record`, etc.)
- Works across existing and newly created collections without regenerating server code
- Exposes live PocketBase collections as MCP resources

## Features

- 22 MCP tools for health, auth, collections, rules, records, and logs
- Collection lifecycle operations (create, update, delete, inspect)
- Record CRUD with filters, sorting, pagination, and field selection
- Superuser auth from environment variables with automatic token refresh, or session auth via tools (`auth_admin`, `auth_user`, `get_auth_status`, `logout`)
- Transactional multi-record writes with `batch_records`
- File uploads in `create_record` and `update_record`
- Server log access to find out why requests fail
- Built-in references for field schema, schema patch examples, and rules syntax

## Installation

```bash
npm install dynamic-pocketbase-mcp
# or
bun install dynamic-pocketbase-mcp
```

## Configure in an AI client

### Claude Desktop

Add to your Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS):

```json
{
  "mcpServers": {
    "dynamic-pocketbase": {
      "command": "npx",
      "args": ["-y", "dynamic-pocketbase-mcp"]
    }
  }
}
```

If `POCKETBASE_URL` is not set, the server defaults to `http://localhost:8090`.

To keep superuser credentials out of the chat, pass them as environment variables instead of using `auth_admin`:

```json
{
  "mcpServers": {
    "dynamic-pocketbase": {
      "command": "npx",
      "args": ["-y", "dynamic-pocketbase-mcp"],
      "env": {
        "POCKETBASE_URL": "https://pb.example.com",
        "POCKETBASE_ADMIN_EMAIL": "admin@example.com",
        "POCKETBASE_ADMIN_PASSWORD": "your-password"
      }
    }
  }
}
```

## Direct usage

```bash
# Use default URL (http://localhost:8090)
npx -y dynamic-pocketbase-mcp

# Use custom PocketBase URL
POCKETBASE_URL=https://pb.example.com \
bunx dynamic-pocketbase-mcp
```

## Simple tutorial: chat with AI using this MCP

After you configure your MCP client, open a chat and try prompts like this:

1. "Set PocketBase URL to `https://pb.example.com`."
2. "Check my PocketBase server health."
3. "List all PocketBase collections."
4. "Authenticate as admin with email `<your-email>` and password `<your-password>`."
5. "Create a collection named `notes` with a required `title` text field."
6. "Create a record in `notes` with title `First note`."
7. "Show all records in `notes`, newest first."
8. "Log out from PocketBase auth session."

If those steps succeed, your AI can now manage schema and data through this MCP server.

## Authentication

**Environment (recommended for superusers).** Set `POCKETBASE_ADMIN_EMAIL` and `POCKETBASE_ADMIN_PASSWORD`. The server logs in on the first request and logs in again shortly before the token expires, or when the server rejects the token. You can also set `POCKETBASE_TOKEN` (for example a long-lived superuser API token). It is used as is, and if credentials are also set, they take over when it expires. Superusers with MFA/OTP enabled cannot use password login.

Automatic login stops as soon as you call `auth_admin`, `auth_user`, `logout`, or `set_base_url`. This means the credentials are never sent to a different server URL. `get_auth_status` reports `autoAuth: true` while it is active.

**Tools.** `auth_admin` or `auth_user`, then `get_auth_status`, then `logout`.

## Read-only mode

Set `POCKETBASE_READONLY=1` to let the AI inspect a server without changing it, for example in production. Tools that create, update, or delete collections or records are not listed, and calls to them are rejected. Authentication and `set_base_url` stay available. This is enforced by this MCP server only, so the credentials themselves keep their full permissions.

## File uploads

`create_record` and `update_record` accept `files`. Each entry names a `field` and gives one of `content` (text), `base64` (binary), or `path`:

```json
{
  "collection": "posts",
  "id": "RECORD_ID",
  "data": {},
  "files": [{ "field": "attachments+", "path": "report.pdf" }]
}
```

`path` only works when `POCKETBASE_FILES_DIR` is set, and only for files inside that directory (relative paths start there). Put nothing secret in it: the model chooses which of those files to upload, and it can also change the server URL with `set_base_url`.

## Available tools

### Health and references
- `health` - Check PocketBase server health status
- `set_base_url` - Update PocketBase URL for current MCP session and clear auth token
- `get_field_schema_reference` - Get field types documentation plus create/update schema examples
- `get_rules_reference` - Get API rules syntax reference

### Authentication
- `auth_admin` - Authenticate as admin/superuser
- `auth_user` - Authenticate as auth collection user (email/username)
- `get_auth_status` - Check current authentication status
- `logout` - Clear authentication session

### Collections
- `list_collections` - List all collections
- `view_collection` - View collection by name or ID
- `create_collection` - Create new collection (auto-adds `created` and `updated` autodate fields for base/auth collections unless provided; views take `viewQuery`, auth collections also take `authRule`, `manageRule`, `otp`, `oauth2`, etc.)
- `update_collection` - Update collection schema/settings (partial object updates allowed; use `fieldUpdates`/`removeFields` for MCP-side schema merging, `newName` inside `fieldUpdates` to rename a field without losing data, or `fields` for direct full-array replacement; see `get_field_schema_reference` examples)
- `delete_collection` - Delete collection
- `update_collection_rules` - Update access control rules (including `authRule` and `manageRule` on auth collections)

### Records
- `list_records` - List/search records with filtering, sorting, pagination (`skipTotal` for faster queries on large collections)
- `view_record` - View single record by ID
- `create_record` - Create new record
- `update_record` - Update existing record
- `delete_record` - Delete record
- `batch_records` - Create/update/upsert/delete multiple records in one transaction (requires Batch API enabled in PocketBase settings)

### Logs
Both need superuser authentication and also work in read-only mode. Logs can contain IP addresses and full request URLs; `token` values in URLs are redacted.
- `list_logs` - List/search server logs, newest first (e.g. filter `data.status>=400`)
- `view_log` - View single log entry by ID

## Development

```bash
# Install dependencies
bun install

# Run in development mode
bun run dev

# Type check
bun run typecheck

# Run tests (builds dist first)
bun run test

# Run live integration test against a real PocketBase instance.
# This uses @fadlee/pocketbase-bin to provision PocketBase automatically.
bun run test:live

# Run all checks (typecheck + tests)
bun run check

# Interactive release helper (bump, check, publish, push tag)
bun run release

# Build for production
bun run build
```

## Environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `POCKETBASE_URL` | No | PocketBase server URL (default: `http://localhost:8090`) |
| `POCKETBASE_ADMIN_EMAIL` | No | Superuser email for automatic login (set together with password) |
| `POCKETBASE_ADMIN_PASSWORD` | No | Superuser password for automatic login |
| `POCKETBASE_TOKEN` | No | Pre-issued auth token sent with every request |
| `POCKETBASE_FILES_DIR` | No | Directory whose files may be uploaded by path |
| `POCKETBASE_READONLY` | No | Set to `1` to disable every tool that changes data or schema |

Additional live-test environment variables:

| Variable | Required | Description |
|----------|----------|-------------|
| `POCKETBASE_LIVE_ADMIN_EMAIL` | No | Admin email for live test bootstrap (default: `admin@example.com`) |
| `POCKETBASE_LIVE_ADMIN_PASSWORD` | No | Admin password for live test bootstrap (default: `supersecret123`) |

## License

MIT
