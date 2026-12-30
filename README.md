# Config Sync for OpenChamber

Move your OpenChamber setup to another instance. Settings, MCP servers, skills, agents, commands and global instructions travel in one .zip bundle. On import you decide for each group what happens.

Install it on both instances. Export on one, copy the .zip bundle to the other, import there.

## What it carries

| Group | Read from | Kind |
| --- | --- | --- |
| OpenChamber settings | `~/.config/openchamber/settings.json`, `preferences.json` | JSON object |
| MCP servers | `mcp` key of `~/.config/opencode/opencode.json` | JSON object |
| OpenCode config, other keys | same file, every key except `mcp` | JSON object |
| Skills | `~/.config/opencode/skills/**` | folders with files |
| Agents | `~/.config/opencode/agents/**` | files |
| Commands | `~/.config/opencode/commands/**` | files |
| Global instructions | `~/.config/opencode/AGENTS.md` | one file |

Not carried: projects and workspaces (`projects` is stripped from `settings.json` and stays on the target), session history, `auth.json`, extension installs, themes.

## Import: one decision per group

Every group gets its own card and its own mode. Nothing changes in a group you leave on **Do nothing**.

JSON groups (settings, MCP, OpenCode config):

- **Only add what is new** — a key the target lacks is written. A shared key keeps the target value.
- **Use the bundle, keep my other keys** — a shared key takes the bundle value. Keys only on the target stay.
- **Use only the bundle** — the group becomes the bundle content. Keys only on the target are gone.

Folder and file groups (skills, agents, commands):

- **Only add new** — existing names are left alone.
- **Add new, overwrite the same name** — shared names take the bundle version, including supporting files inside a skill.
- **Remove old, add new** — items only on the target are deleted, then the bundle is written.

Global instructions: **Do nothing** or **Use only the bundle**.

## Safety

- Before any import the extension writes the current state to `/home/openchamber/config-export/openchamber-config-pre-import-<timestamp>.zip`. That file is a valid bundle, so it imports back.
- Credential-like values are left out of a bundle: keys that read like `token`, `secret`, `password`, `apiKey`, `authorization`, `cookie`, `private_key`. They are listed after export. A checkbox keeps them, and a bundle with them is a credential file.
- `projects` is stripped from `settings.json`. A replace of settings keeps the target's own project list.
- Reload OpenChamber (Ctrl+R) after an import: the running page keeps the values it loaded before.

## Install

In OpenChamber: **Settings → Extensions** → paste the repository URL or the absolute path of this folder → approve the local service.

The extension ships a local service. It runs with your user access and does the file work; the panel itself stays sandboxed and has no network.

## Layout of a bundle (.zip)

```
/home/openchamber/config-export/openchamber-config-<timestamp>.zip
  manifest.json
  settings/settings.json
  settings/preferences.json
  opencode/opencode.json
  opencode/AGENTS.md
  opencode/skills/<id>/**
  opencode/agents/<name>.md
  opencode/commands/<name>.md
```

`manifest.json` is at the zip root. It names the groups the bundle carries and the values left out. The zip is stored without compression and reads zips written with deflate too.

## Development

```
bun install
bun run test      # node --test on the service logic
bun run build     # panel/src/main.js -> panel/main.js (IIFE)
```

`service/main.js` is plain ESM Node and needs no build. It starts an HTTP server on `127.0.0.1` only when `OPENCHAMBER_SERVICE_PORT` is set.

## Limits

- Files move through the host service proxy; a bundle is written by the service itself, so there is no size limit per file.
- A skill is one top-level folder. A name is the folder name.
- Only version 1 of the bundle format is read.
