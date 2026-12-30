import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'config-sync-'));
process.env.HOME = home;
const svc = await import('../service/main.js');
const P = svc.PATHS;

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

function seed() {
  fs.rmSync(path.join(home, '.config'), { recursive: true, force: true });
  fs.rmSync(svc.ROOT, { recursive: true, force: true });
  write(P.settings, { theme: 'dark', projects: [{ id: 'p1', directory: '/work/p1' }], terminal: { shell: 'zsh' } });
  write(P.preferences, { 'chat.showUsage': { value: true, updatedAt: 1 }, 'ui.density': { value: 'cozy', updatedAt: 1 } });
  write(P.opencode, {
    mcp: {
      github: { type: 'local', command: ['npx', 'github-mcp'], environment: { GITHUB_TOKEN: 'ghp_secret' } },
      slack: { type: 'remote', url: 'https://mcp.slack.example' },
    },
    model: 'openai/gpt-5',
    permission: { edit: 'ask' },
  });
  write(P.instructions, '# Rules\nold\n');
  write(path.join(P.skills, 'alpha/SKILL.md'), '# alpha v1');
  write(path.join(P.skills, 'alpha/notes.md'), 'alpha note');
  write(path.join(P.skills, 'beta/SKILL.md'), '# beta');
  write(path.join(P.agents, 'build.md'), '# build agent');
  write(path.join(P.commands, 'review.md'), '# review');
}

const ALL = { settings: true, mcp: true, opencode: true, skills: true, agents: true, commands: true, instructions: true };

test('export leaves out credentials and machine paths', () => {
  seed();
  const { manifest } = svc.exportConfig(path.join(svc.ROOT, 'b1'), { include: ALL });
  const dir = path.join(svc.ROOT, 'b1');
  const settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings/settings.json'), 'utf8'));
  const opencode = JSON.parse(fs.readFileSync(path.join(dir, 'opencode/opencode.json'), 'utf8'));
  assert.deepEqual(settings.projects, undefined);
  assert.equal(settings.theme, 'dark');
  assert.deepEqual(opencode.mcp.github.environment, {});
  assert.equal(opencode.mcp.slack.url, 'https://mcp.slack.example');
  assert.ok(manifest.stripped.some((s) => s.includes('GITHUB_TOKEN')));
  assert.ok(manifest.stripped.some((s) => s.includes('projects')));
  assert.deepEqual(manifest.groups.skills.names, ['alpha', 'beta']);
});

test('inventory reports new, same and only-here items', () => {
  seed();
  const dir = path.join(svc.ROOT, 'b2');
  svc.exportZip(`${dir}.zip`, { include: ALL });
  write(path.join(P.skills, 'gamma/SKILL.md'), '# gamma');
  fs.rmSync(path.join(P.skills, 'beta'), { recursive: true });
  const inv = svc.inventory(`~/${path.relative(home, dir)}.zip`);
  assert.deepEqual(inv.bundle.diff.skills.added, ['beta']);
  assert.deepEqual(inv.bundle.diff.skills.conflict, ['alpha']);
  assert.deepEqual(inv.bundle.diff.skills.onlyLocal, ['gamma']);
  assert.deepEqual(inv.bundle.diff.mcp.conflict.sort(), ['github', 'slack']);
});

test('import with add mode changes nothing that exists', () => {
  seed();
  const dir = path.join(svc.ROOT, 'b3');
  svc.exportZip(`${dir}.zip`, { include: ALL });
  write(path.join(P.skills, 'alpha/SKILL.md'), '# alpha local');
  fs.rmSync(path.join(P.skills, 'beta'), { recursive: true });
  svc.importConfig(`${dir}.zip`, { skills: 'add' });
  assert.equal(fs.readFileSync(path.join(P.skills, 'alpha/SKILL.md'), 'utf8'), '# alpha local');
  assert.ok(fs.existsSync(path.join(P.skills, 'beta/SKILL.md')));
});

test('import with merge overwrites the same name and copies supporting files', () => {
  seed();
  const dir = path.join(svc.ROOT, 'b4');
  svc.exportZip(`${dir}.zip`, { include: ALL });
  write(path.join(P.skills, 'alpha/SKILL.md'), '# alpha local');
  fs.rmSync(path.join(P.skills, 'alpha/notes.md'));
  svc.importConfig(`${dir}.zip`, { skills: 'merge' });
  assert.equal(fs.readFileSync(path.join(P.skills, 'alpha/SKILL.md'), 'utf8'), '# alpha v1');
  assert.equal(fs.readFileSync(path.join(P.skills, 'alpha/notes.md'), 'utf8'), 'alpha note');
});

test('import with replace removes old items and adds new ones', () => {
  seed();
  const dir = path.join(svc.ROOT, 'b5');
  svc.exportZip(`${dir}.zip`, { include: ALL });
  write(path.join(P.skills, 'gamma/SKILL.md'), '# gamma');
  fs.rmSync(path.join(P.skills, 'beta'), { recursive: true });
  const result = svc.importConfig(`${dir}.zip`, { skills: 'replace', mcp: 'replace', settings: 'replace' });
  assert.equal(fs.existsSync(path.join(P.skills, 'gamma')), false);
  assert.ok(fs.existsSync(path.join(P.skills, 'beta/SKILL.md')));
  assert.equal(result.results.skills.removed, 1);
  assert.equal(result.results.skills.added, 1);
  const opencode = JSON.parse(fs.readFileSync(P.opencode, 'utf8'));
  assert.ok(opencode.mcp.github);
  assert.equal(opencode.model, 'openai/gpt-5');
  const settings = JSON.parse(fs.readFileSync(P.settings, 'utf8'));
  assert.equal(settings.projects.length, 1, 'machine facts stay on a replace of settings');
});

test('settings add keeps local values, overwrite takes bundle values', () => {
  seed();
  const dir = path.join(svc.ROOT, 'b6');
  svc.exportZip(`${dir}.zip`, { include: ALL });
  write(P.settings, { theme: 'light', newKey: 'keep me', projects: [] });
  svc.importConfig(`${dir}.zip`, { settings: 'add' });
  let settings = JSON.parse(fs.readFileSync(P.settings, 'utf8'));
  assert.equal(settings.theme, 'light');
  assert.equal(settings.terminal.shell, 'zsh');
  assert.equal(settings.newKey, 'keep me');

  svc.importConfig(`${dir}.zip`, { settings: 'overwrite' });
  settings = JSON.parse(fs.readFileSync(P.settings, 'utf8'));
  assert.equal(settings.theme, 'dark');
  assert.equal(settings.newKey, 'keep me');
});

test('a pre-import backup is importable', () => {
  seed();
  const dir = path.join(svc.ROOT, 'b7');
  svc.exportZip(`${dir}.zip`, { include: ALL });
  const result = svc.importConfig(`${dir}.zip`, { agents: 'replace' });
  const backup = path.join(home, result.backup.slice(2));
  assert.ok(backup.endsWith('.zip'));
  assert.ok(fs.existsSync(backup));
  const inv = svc.inventory(result.backup);
  assert.deepEqual(inv.bundle.diff.agents.added, []);
});

test('mcp servers in the v2 nested layout export one per server and merge per server', async () => {
  seed();
  fs.writeFileSync(
    P.opencode,
    JSON.stringify({
      mcp: { servers: { alpha: { type: 'local', command: ['a'] }, beta: { type: 'remote', url: 'https://b' } } },
      model: 'x/y',
    }),
  );
  const dir = path.join(svc.ROOT, 'b8');
  const { manifest } = svc.exportZip(`${dir}.zip`, { include: { mcp: true } });
  assert.deepEqual(manifest.groups.mcp.names.sort(), ['alpha', 'beta']);

  fs.writeFileSync(
    P.opencode,
    JSON.stringify({ mcp: { servers: { alpha: { type: 'local', command: ['mine'] } } }, model: 'x/y' }),
  );
  const inv = svc.inventory(`${dir}.zip`);
  assert.deepEqual(inv.bundle.diff.mcp.added, ['beta']);
  assert.deepEqual(inv.bundle.diff.mcp.conflict, ['alpha']);

  svc.importConfig(`${dir}.zip`, { mcp: 'add' });
  let doc = JSON.parse(fs.readFileSync(P.opencode, 'utf8'));
  assert.deepEqual(doc.mcp.servers.alpha.command, ['mine']);
  assert.equal(doc.mcp.servers.beta.url, 'https://b');
  assert.equal(doc.mcp.servers.servers, undefined);

  svc.importConfig(`${dir}.zip`, { mcp: 'overwrite' });
  doc = JSON.parse(fs.readFileSync(P.opencode, 'utf8'));
  assert.deepEqual(doc.mcp.servers.alpha.command, ['a']);

  const gone = JSON.parse(fs.readFileSync(P.opencode, 'utf8'));
  gone.mcp.servers.gamma = { type: 'local', command: ['g'] };
  fs.writeFileSync(P.opencode, JSON.stringify(gone));
  svc.importConfig(`${dir}.zip`, { mcp: 'replace' });
  doc = JSON.parse(fs.readFileSync(P.opencode, 'utf8'));
  assert.deepEqual(Object.keys(doc.mcp.servers).sort(), ['alpha', 'beta']);
  assert.equal(doc.model, 'x/y');
});
