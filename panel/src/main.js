import { connectHost } from '@openchamber/sdk';

const host = connectHost();
const app = document.getElementById('app');
const PANEL_VERSION = '0.2.4';

const MODE_LABEL = {
  skip: 'Do nothing',
  add: 'Only add what is new',
  overwrite: 'Use the bundle, keep my other keys',
  replace: 'Use only the bundle',
  merge: 'Add new, overwrite the same name',
};

const MODE_LABEL_TREE = {
  skip: 'Do nothing',
  add: 'Only add new',
  merge: 'Add new, overwrite the same name',
  replace: 'Remove old, add new',
};

const MODE_HINT = {
  skip: 'Nothing in this group changes.',
  add: 'Items that already exist here keep their version.',
  overwrite: 'A key both sides have takes the bundle value. Keys only here stay.',
  replace: 'The bundle becomes the whole group. Items only here are gone.',
  merge: 'Every bundle item is written. A shared name takes the bundle version.',
};

const EXPORT_GROUPS = [
  ['settings', 'OpenChamber settings (settings.json, preferences.json)'],
  ['mcp', 'MCP servers'],
  ['opencode', 'OpenCode config, other keys (providers, models, permissions)'],
  ['skills', 'Skills'],
  ['agents', 'Agents'],
  ['commands', 'Commands'],
  ['instructions', 'Global instructions (AGENTS.md)'],
];

const state = {
  inventory: null,
  bundle: null,
  decisions: {},
  exportGroups: new Set(EXPORT_GROUPS.map(([id]) => id)),
  includeSecrets: false,
  busy: false,
  armed: false,
  message: '',
  error: '',
};

function esc(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

async function call(path, body) {
  const answer = await host.serviceRequest({ method: 'POST', path, body: JSON.stringify(body || {}) });
  const parsed = JSON.parse(answer.body || '{}');
  if (answer.status >= 400) throw new Error(parsed.error || `service answered ${answer.status}`);
  return parsed;
}

async function refresh(bundle) {
  state.inventory = await call('/inventory', { bundle: bundle || null });
  state.bundle = state.inventory.bundle || null;
  if (!state.bundle) state.decisions = {};
}

function groupCard(group) {
  const diff = state.bundle?.diff?.[group.id] || { added: [], conflict: [], onlyLocal: [] };
  const labels = group.kind === 'tree' ? MODE_LABEL_TREE : MODE_LABEL;
  const modes = group.modes;
  const chosen = state.decisions[group.id] || 'skip';
  const names = (list) => (list.length ? `<ul class="names">${list.slice(0, 40).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '');
  const extra = group.id === 'instructions'
    ? (diff.added.length ? 'Not on this instance yet.' : diff.conflict.length ? 'This instance already has one.' : 'The bundle carries none.')
    : '';
  return `
    <div class="group">
      <header>
        <strong>${esc(group.label)}</strong>
        <span class="counts">${diff.added.length} new · ${diff.conflict.length} same · ${diff.onlyLocal.length} only here</span>
      </header>
      <div class="opts">
        ${modes
          .map(
            (mode) => `<label><input type="radio" name="g-${group.id}" value="${mode}" ${mode === chosen ? 'checked' : ''} />
              <span>${esc(labels[mode] || MODE_LABEL[mode])}<br /><small>${esc(MODE_HINT[mode] || '')}</small></span></label>`,
          )
          .join('')}
      </div>
      ${extra ? `<div class="note">${esc(extra)}</div>` : ''}
      ${names(diff.conflict)}
    </div>`;
}

function render() {
  const inv = state.inventory;
  if (!inv) {
    app.innerHTML = '<p class="sub">Starting the local service…</p>';
    return;
  }
  const bundle = state.bundle;
  app.innerHTML = `
    <h1>Config Sync <small style="font-weight:400;color:var(--muted)">v${PANEL_VERSION}</small></h1>
    <p class="sub">Move this instance's config to another instance. One decision per group.</p>

    <section>
      <h2>Export</h2>
      ${EXPORT_GROUPS.map(
        ([id, label]) => `<label class="row"><input type="checkbox" data-export="${id}" ${state.exportGroups.has(id) ? 'checked' : ''} />
          <span>${esc(label)}</span><span class="count">${esc(inv.local[id] ?? 0)}</span></label>`,
      ).join('')}
      <label class="row warn"><input type="checkbox" data-secrets ${state.includeSecrets ? 'checked' : ''} />
        <span>Keep credential values (tokens, keys, passwords)</span></label>
      <div class="note">Writes a .zip file in <span class="mono">${esc(inv.root)}/</span>. Copy it to the other machine, into the same folder.</div>
      <div class="actions"><button class="primary" data-action="export" ${state.busy ? 'disabled' : ''}>Export</button></div>
    </section>

    <section>
      <h2>Import</h2>
      ${
        inv.bundles.length
          ? `<label class="row"><span>Bundle</span></label>
             <select id="bundle-select">
               <option value="">Choose a bundle…</option>
               ${inv.bundles.map((b) => `<option value="${esc(b)}" ${bundle && bundle.path === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}
             </select>`
          : '<div class="note">No bundle found yet. Export one, or copy a bundle .zip into the export folder.</div>'
      }
      <div class="actions">
        <input type="text" id="bundle-path" placeholder="/home/openchamber/config-export/openchamber-config-….zip" value="${esc(bundle ? bundle.path : '')}" />
        <button data-action="read" ${state.busy ? 'disabled' : ''}>Read</button>
      </div>
    </section>

    ${bundle ? `
    <section>
      <h2>What to bring over</h2>
      ${bundle.groups ? inv.groups.map((g) => (bundle.groups[g.id] ? groupCard(g) : '')).join('') : ''}
      <div class="note">A backup of this instance goes to <span class="mono">${esc(inv.root)}/openchamber-config-pre-import-…</span> before anything changes.</div>
      <div class="actions"><button class="${state.armed ? 'primary' : ''}" data-action="apply" ${state.busy ? 'disabled' : ''}>${state.armed ? 'Confirm import' : 'Apply import'}</button>
        ${state.armed ? `<button data-action="cancel" ${state.busy ? 'disabled' : ''}>Cancel</button>` : ''}</div>
      ${!hasPicked() ? '<p class="note" id="pick-hint">Pick a mode above for at least one group.</p>' : ''}
      ${state.error || state.message ? `<p class="${state.error ? 'err ' : ''}result" id="import-status">${esc(state.error || state.message)}</p>` : ''}
    </section>` : ''}

    ${!bundle && state.error ? `<p class="err result">${esc(state.error)}</p>` : ''}
    ${!bundle && state.message ? `<p class="result">${esc(state.message)}</p>` : ''}
  `;
  bind();
}

function hasPicked() {
  return Object.values(state.decisions).some((mode) => mode && mode !== 'skip');
}

function bind() {
  app.querySelectorAll('[data-export]').forEach((box) => {
    box.onchange = () => {
      const id = box.dataset.export;
      if (box.checked) state.exportGroups.add(id);
      else state.exportGroups.delete(id);
    };
  });
  const secrets = app.querySelector('[data-secrets]');
  if (secrets) secrets.onchange = () => (state.includeSecrets = secrets.checked);
  app.querySelectorAll('input[type="radio"][name^="g-"]').forEach((radio) => {
    radio.onchange = () => {
      state.decisions[radio.name.slice(2)] = radio.value;
      const hint = app.querySelector('#pick-hint');
      if (hint) hint.hidden = hasPicked();
    };
  });
  const read = app.querySelector('#bundle-path');
  if (read) read.onchange = () => {};
  app.querySelectorAll('[data-action]').forEach((button) => {
    button.onclick = () => run(button.dataset.action);
  });
}

async function run(action) {
  console.log('[config-sync] action', action, 'busy', state.busy);
  if (state.busy) return;
  state.error = '';
  state.message = '';
  if (action === 'export') {
    state.busy = true;
    render();
    try {
      const include = Object.fromEntries(EXPORT_GROUPS.map(([id]) => [id, state.exportGroups.has(id)]));
      const result = await call('/export', { include, includeSecrets: state.includeSecrets });
      state.message = `Wrote ${result.dir} (${result.groups.length} groups, ${result.stripped.length} credential values left out).`;
      await refresh(result.dir);
    } catch (error) {
      state.error = String(error.message || error);
    }
    state.busy = false;
    render();
    return;
  }

  if (action === 'read') {
    const input = app.querySelector('#bundle-path');
    const select = app.querySelector('#bundle-select');
    const chosen = (input?.value || '').trim() || select?.value || '';
    state.busy = true;
    render();
    try {
      await refresh(chosen);
      if (state.inventory.error) state.error = state.inventory.error;
      else if (!state.bundle) state.error = 'That folder has no bundle.';
      else state.decisions = {};
    } catch (error) {
      state.error = String(error.message || error);
    }
    state.busy = false;
    render();
    return;
  }

  if (action === 'cancel') {
    state.armed = false;
    render();
    return;
  }

  if (action === 'apply') {
    const picked = Object.entries(state.decisions).filter(([, mode]) => mode && mode !== 'skip');
    if (!picked.length) {
      state.error = 'Choose a mode for at least one group.';
      render();
      return;
    }
    if (!state.armed) {
      state.armed = true;
      state.message = `Ready to apply ${picked.length} group(s) from ${state.bundle.path}. Click Confirm import.`;
      render();
      return;
    }
    state.armed = false;
    state.busy = true;
    render();
    try {
      const result = await call('/import', { bundle: state.bundle.path, decisions: state.decisions });
      const lines = Object.entries(result.results).map(
        ([id, r]) => `${id}: ${r.mode} — +${r.added} added, ${r.updated} updated, ${r.removed} removed${r.error ? ` (${r.error})` : ''}`,
      );
      state.message = `Backup: ${result.backup}\n${lines.join('\n')}\nReload OpenChamber (Ctrl+R) to see the new settings.`;
      host.toast({ kind: 'success', message: 'Config imported. Reload to see the changes.' });
    } catch (error) {
      state.error = String(error.message || error);
    }
    state.busy = false;
    render();
  }
}

host.onReady((ctx) => {
  document.documentElement.dataset.theme = ctx.theme?.mode === 'dark' ? 'dark' : 'light';
  if (!state.inventory) {
    refresh(null)
      .catch((error) => (state.error = String(error.message || error)))
      .finally(render);
  }
});

render();
