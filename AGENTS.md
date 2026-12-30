# Agent notes

- The panel is `panel/src/main.js`, bundled into `panel/main.js` (IIFE). Rebuild after every edit: `bun run build`.
- The service is `service/main.js`, plain ESM Node. It holds all disk logic and the merge rules. Tests import it with `HOME` set to a temp folder.
- Keep the four import modes per group: `skip`, `add`, `overwrite`, `replace` for JSON groups; `skip`, `add`, `merge`, `replace` for folder groups; `skip`, `replace` for instructions.
- New group = one entry in `GROUPS` and one branch in `exportConfig`, `inventory` and `importConfig`.
- Never write credential values into a bundle unless the user ticks the box.
- Run `bun run check` before a commit.
