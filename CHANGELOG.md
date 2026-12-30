# Changelog

## 0.2.4

- Apply import stays enabled; the mode hint hides once a mode is picked.

## 0.2.2

- Apply import is disabled until a group has a mode, with a note beside it.

## 0.2.1

- Panel shows its version.
- Import status and errors show next to the Apply import button.

## 0.2.0

- MCP servers in the `mcp.servers` layout export one per server and merge per server.
- Import confirm works inside the sandboxed panel: click Apply import, then Confirm import.
- Bundles are written and read as .zip in `/home/openchamber/config-export/`.

## 0.1.0

- Export OpenChamber settings, MCP servers, other OpenCode config, skills, agents, commands and global instructions to a bundle folder.
- Import with one decision per group: skip, add, overwrite/merge, or replace.
- Credential-like values are left out unless the user opts in.
- A pre-import backup is written and is itself a valid bundle.
