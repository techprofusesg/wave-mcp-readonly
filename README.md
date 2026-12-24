# Wave MCP Server (read-only)

A small, read-only [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for the [Wave GraphQL API](https://developer.waveapps.com/). It lets Claude Desktop, Claude Code and other MCP clients answer questions about your Wave businesses, invoices, customers and chart of accounts, without being able to change anything.

Built and maintained by [TechProfuse](https://tp.io/partners/claude/), which helps teams connect Claude to the business systems they already use.

## What it does

| Tool | What it returns | Wave GraphQL query |
|---|---|---|
| `list_businesses` | The Wave businesses the token can access, with their IDs | `businesses` |
| `list_invoices` | Invoices in the configured business, optionally filtered by status, customer, invoice date range or invoice number | `business.invoices` |
| `get_invoice` | One invoice with its line items | `business.invoice(id:)` |
| `list_customers` | Customers sorted by name, with outstanding and overdue amounts, optionally filtered by email | `business.customers` |
| `list_accounts` | The chart of accounts, optionally filtered by account type | `business.accounts` |

Example questions:

- "Which Wave invoices are overdue, and how much is outstanding?"
- "Show me invoice 1001 and its line items."
- "List our income accounts in Wave."

## Read-only by design

- GraphQL sends every operation over HTTP `POST`, including reads. The server only sends `query` documents that are written into its own source code. A guard checks every document before it is sent and refuses anything that is not a single `query` operation, so mutations and subscriptions are never sent.
- The server has no tool that creates, edits, sends, approves or deletes anything.
- All five tools are marked with the MCP `readOnlyHint` annotation.
- If you use an OAuth 2.0 token, request only **read scopes** (see below). Wave full access tokens have the same permissions as your user account, so for those the server's own query-only guard is the protection.
- Credentials are read only from environment variables. Nothing is stored or logged by the server, and tokens are never written to output.
- Responses are trimmed to the useful fields.

## Requirements

- Node.js 20 or newer
- A Wave account and a Wave application created under [Manage applications](https://developer.waveapps.com/) in the Wave Developer Portal

## Installation

```bash
git clone https://github.com/techprofusesg/wave-mcp-readonly.git
cd wave-mcp-readonly
npm install
npm run build
```

## Getting credentials

1. Follow the Wave Developer Portal steps to [create an application](https://developer.waveapps.com/hc/en-us/articles/50682251860884-2-Create-an-application).
2. Create a token as described in [Wave authentication](https://developer.waveapps.com/hc/en-us/articles/50682277703188-3-Authentication). For your own Wave account you can create a full access token. For apps used by other Wave users, use OAuth 2.0 and request only these read scopes:
   `business:read customer:read invoice:read account:read`
   See [Wave OAuth scopes](https://developer.waveapps.com/hc/en-us/articles/360032818132-OAuth-Scopes).
3. Find your business ID by running the `list_businesses` tool, or with the [list businesses query](https://developer.waveapps.com/hc/en-us/articles/360032908111-Query-List-businesses).

## Configuration

| Variable | Required | Description |
|---|---|---|
| `WAVE_ACCESS_TOKEN` | Yes | A Wave access token (full access token or OAuth 2.0 token). |
| `WAVE_BUSINESS_ID` | Yes | The Wave business to read for invoices, customers and accounts. |

## Claude Desktop setup

Add this to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`; Windows: `%APPDATA%\Claude\claude_desktop_config.json`), then restart Claude Desktop.

```json
{
  "mcpServers": {
    "wave": {
      "command": "node",
      "args": ["/absolute/path/to/wave-mcp-readonly/dist/index.js"],
      "env": {
        "WAVE_ACCESS_TOKEN": "your-access-token",
        "WAVE_BUSINESS_ID": "your-business-id"
      }
    }
  }
}
```

The same file is saved as [`claude_desktop_config.example.json`](claude_desktop_config.example.json).

## Claude Code setup

```bash
claude mcp add wave \
  -e WAVE_ACCESS_TOKEN=your-access-token \
  -e WAVE_BUSINESS_ID=your-business-id \
  -- node /absolute/path/to/wave-mcp-readonly/dist/index.js
```

## Development and tests

```bash
npm run build   # compile TypeScript
npm test        # build, then run the test suite against a local mock of the Wave API
```

The tests start the server over stdio with the MCP client SDK and check that only the five read tools are offered, that every document sent to Wave is a single `query` and never a `mutation`, that the guard refuses mutations, subscriptions and batched operations, and that bad IDs are rejected. They use made-up data and never contact Wave.

## Data and privacy

Invoice and customer data can include personal data. Before connecting an MCP server to accounting data, check your organisation's data rules and the terms of the AI service you use. Limiting who can run the server is a simple first step.

## About

Built and maintained by TechProfuse. For help connecting Claude to Wave, Xero, QuickBooks, Zoho Books, Google Workspace, Microsoft 365 and other business systems, see [Claude implementation by TechProfuse](https://tp.io/partners/claude/). Tech Profuse Pvt Ltd (India) is an Anthropic Claude Select Partner.

This project is not affiliated with or endorsed by Wave Financial or Anthropic. Wave is a trademark of Wave Financial Inc. Claude is a trademark of Anthropic.

## Licence

[MIT](LICENSE)
