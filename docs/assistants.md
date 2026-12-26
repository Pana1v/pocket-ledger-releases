# Claude, Qwen and other assistants

The Linux package includes an MCP server. It needs Node.js 18 or newer and a connected Google Sheet.

```bash
pocket-ledger-mcp connect '<the line from your sheet>'
```

**Claude Code**
```bash
claude mcp add pocket-ledger -- pocket-ledger-mcp
```

**Qwen Code**, in `~/.qwen/settings.json`
```json
{ "mcpServers": { "pocket-ledger": { "command": "pocket-ledger-mcp" } } }
```

You can then ask things like "What did I spend on food last month?", "Lent Sam 200 from cash" or "Import my old bank tab".

- New entries and answers to open questions are saved straight away.
- Edits, imports and column changes are shown to you first and need `apply_change`. Do not set that tool to always allow.
- The assistant can see every tab in that spreadsheet, and what it reads goes to the company that runs it. Keep anything else in a different spreadsheet.
