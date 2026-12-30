#!/usr/bin/env node
// Config Sync local service. Does all disk work: export, inventory, import.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';

const HOME = process.env.HOME || os.homedir();
export const ROOT = path.join(HOME, 'config-export');
export const BUNDLE_PREFIX = 'openchamber-config-';
export const BACKUP_PREFIX = 'openchamber-config-pre-import-';
const OC = path.join(HOME, '.config', 'openchamber');
const OPC = path.join(HOME, '.config', 'opencode');

export const PATHS = {
  settings: path.join(OC, 'settings.json'),
  preferences: path.join(OC, 'preferences.json'),
  opencode: path.join(OPC, 'opencode.json'),
  instructions: path.join(OPC, 'AGENTS.md'),
  skills: path.join(OPC, 'skills'),
  agents: path.join(OPC, 'agents'),
  commands: path.join(OPC, 'commands'),
};

export const FORMAT = 'openchamber-config-sync';
export const FORMAT_VERSION = 1;

// Each group is asked separately on import.
export const GROUPS = [
  { id: 'settings', label: 'OpenChamber settings', kind: 'json', modes: ['skip', 'add', 'overwrite', 'replace'] },
  { id: 'mcp', label: 'MCP servers', kind: 'json', modes: ['skip', 'add', 'overwrite', 'replace'] },
  { id: 'opencode', label: 'OpenCode config (other keys)', kind: 'json', modes: ['skip', 'add', 'overwrite', 'replace'] },
  { id: 'skills', label: 'Skills', kind: 'tree', modes: ['skip', 'add', 'merge', 'replace'] },
  { id: 'agents', label: 'Agents', kind: 'tree', modes: ['skip', 'add', 'merge', 'replace'] },
  { id: 'commands', label: 'Commands', kind: 'tree', modes: ['skip', 'add', 'merge', 'replace'] },
  { id: 'instructions', label: 'Global instructions (AGENTS.md)', kind: 'file', modes: ['skip', 'replace'] },
];

const SECRET_KEY = /(^|_|\b)(token|secret|password|passwd|apikey|api_key|cookie|bearer|private_key|client_secret|jwt|credential|authorization)($|_)/i;

// ---------- small fs helpers ----------

export function readJson(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.trim()) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function list(p) {
  try {
    return fs.readdirSync(p, { withFileTypes: true });
  } catch {
    return [];
  }
}

function walkFiles(root, rel = '') {
  const out = [];
  for (const entry of list(path.join(root, rel))) {
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walkFiles(root, next));
    else if (entry.isFile()) out.push(next);
  }
  return out;
}

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function safeRel(rel) {
  const clean = String(rel || '').replace(/\\/g, '/');
  if (!clean || clean.startsWith('/') || clean.includes('..') || clean.includes('\0')) return null;
  return clean;
}

function omit(obj, keys) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) if (!keys.includes(k)) out[k] = v;
  return out;
}

// Drop credential-like values on the way out. Keep the key names in `stripped`.
export function stripCredentials(value, prefix, stripped, seen = new Set()) {
  if (Array.isArray(value)) return value.map((item, i) => stripCredentials(item, `${prefix}[${i}]`, stripped, seen));
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const at = `${prefix}.${k}`;
    if (SECRET_KEY.test(k) && (typeof v === 'string' ? v.length > 0 : v != null)) {
      stripped.push(at);
      continue;
    }
    out[k] = stripCredentials(v, at, stripped, seen);
  }
  return out;
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// add: only keys the local side lacks. overwrite: bundle wins, local-only keys stay.
export function mergeJson(local, bundle, mode) {
  if (mode === 'add') {
    if (!isPlainObject(local) || !isPlainObject(bundle)) return local === undefined ? bundle : local;
    const out = { ...local };
    for (const [k, v] of Object.entries(bundle)) {
      if (!(k in out)) out[k] = v;
      else if (isPlainObject(out[k]) && isPlainObject(v)) out[k] = mergeJson(out[k], v, 'add');
    }
    return out;
  }
  if (mode === 'overwrite') {
    if (!isPlainObject(local) || !isPlainObject(bundle)) return bundle;
    const out = { ...local };
    for (const [k, v] of Object.entries(bundle)) {
      out[k] = isPlainObject(out[k]) && isPlainObject(v) ? mergeJson(out[k], v, 'overwrite') : v;
    }
    return out;
  }
  return bundle;
}

function diffKeys(localObj, bundleObj) {
  const local = isPlainObject(localObj) ? localObj : {};
  const bundle = isPlainObject(bundleObj) ? bundleObj : {};
  const added = Object.keys(bundle).filter((k) => !(k in local));
  const conflict = Object.keys(bundle).filter((k) => k in local);
  const onlyLocal = Object.keys(local).filter((k) => !(k in bundle));
  return { added, conflict, onlyLocal };
}


// ---------- zip (stored + deflate, no dependencies) ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

export function writeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const { time, day } = dosTime();
  for (const file of files) {
    const name = Buffer.from(file.name.replace(/\\/g, '/'), 'utf8');
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // utf8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n += 1) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('Damaged zip central directory');
    const method = buf.readUInt16LE(at + 10);
    const compSize = buf.readUInt32LE(at + 20);
    const uncompSize = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const localOffset = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(start, start + compSize);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`Unsupported zip compression method ${method} in ${name}`);
    if (data.length !== uncompSize) throw new Error(`Bad size for ${name}`);
    out.push({ name, data });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function unzipTo(zipPath, dest) {
  for (const entry of readZip(fs.readFileSync(zipPath))) {
    const clean = safeRel(entry.name);
    if (!clean || entry.name.endsWith('/')) continue;
    const out = path.join(dest, clean);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, entry.data);
  }
  return dest;
}

export function exportZip(zipPath, options = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'config-sync-export-'));
  try {
    const { manifest } = exportConfig(tmp, options);
    const files = walkFiles(tmp).map((rel) => ({ name: rel, data: fs.readFileSync(path.join(tmp, rel)) }));
    files.sort((a, b) => (a.name === 'manifest.json' ? -1 : b.name === 'manifest.json' ? 1 : a.name.localeCompare(b.name)));
    fs.mkdirSync(path.dirname(zipPath), { recursive: true });
    fs.writeFileSync(zipPath, writeZip(files));
    return { file: zipPath, manifest };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// A bundle path is a .zip file. A plain folder still works for development.
function withBundle(bundlePath, fn) {
  const abs = expandHome(bundlePath);
  if (/\.zip$/i.test(abs)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'config-sync-import-'));
    try {
      if (!isFile(abs)) throw new Error(`No bundle file at ${bundlePath}`);
      return fn(unzipTo(abs, tmp), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return fn(abs, false);
}


// OpenCode config layouts: `mcp: { name: {...} }` (v1) or `mcp: { servers: { name: {...} } }` (v2).
function mcpMap(doc) {
  const mcp = isPlainObject(doc?.mcp) ? doc.mcp : {};
  if (isPlainObject(mcp.servers) && Object.keys(mcp).every((k) => k === 'servers' || k === 'servers_meta')) return mcp.servers;
  return mcp;
}

function mcpNested(doc) {
  return isPlainObject(doc?.mcp) && isPlainObject(doc.mcp.servers);
}

// ---------- bundle layout ----------

function bundleFile(target, rel) {
  return path.join(target, rel);
}

export function exportConfig(target, options = {}) {
  const include = options.include || {};
  const withSecrets = options.includeSecrets === true;
  const manifest = {
    format: FORMAT,
    version: FORMAT_VERSION,
    createdAt: new Date().toISOString(),
    groups: {},
    stripped: [],
  };

  if (include.settings) {
    const keys = new Set();
    for (const [name, file] of [['settings', PATHS.settings], ['preferences', PATHS.preferences]]) {
      let doc = readJson(file);
      if (!doc) continue;
      if (name === 'settings') {
        if (doc.projects) manifest.stripped.push('settings.json.projects');
        doc = omit(doc, ['projects']);
      }
      if (!withSecrets) doc = stripCredentials(doc, `${name}.json`, manifest.stripped);
      writeJson(bundleFile(target, `settings/${name}.json`), doc);
      for (const k of Object.keys(doc)) keys.add(k);
    }
    manifest.groups.settings = { keys: [...keys] };
  }

  if (include.mcp || include.opencode) {
    let doc = readJson(PATHS.opencode) || {};
    if (!withSecrets) doc = stripCredentials(doc, 'opencode.json', manifest.stripped);
    writeJson(bundleFile(target, 'opencode/opencode.json'), doc);
    if (include.mcp) manifest.groups.mcp = { names: Object.keys(mcpMap(doc)) };
    if (include.opencode) manifest.groups.opencode = { keys: Object.keys(omit(doc, ['mcp'])) };
  }

  for (const [id, dir] of [['skills', PATHS.skills], ['agents', PATHS.agents], ['commands', PATHS.commands]]) {
    if (!include[id]) continue;
    const names = new Set();
    const files = walkFiles(dir);
    for (const rel of files) {
      const clean = safeRel(rel);
      if (!clean) continue;
      names.add(id === 'skills' ? clean.split('/')[0] : clean);
      copyFile(path.join(dir, clean), bundleFile(target, `opencode/${id}/${clean}`));
    }
    manifest.groups[id] = { names: [...names].sort(), files: files.length };
  }

  if (include.instructions && isFile(PATHS.instructions)) {
    const text = fs.readFileSync(PATHS.instructions, 'utf8');
    writeText(bundleFile(target, 'opencode/AGENTS.md'), text);
    manifest.groups.instructions = { chars: text.length };
  }

  writeJson(bundleFile(target, 'manifest.json'), manifest);
  return { dir: target, manifest };
}

function localState() {
  const settings = readJson(PATHS.settings) || {};
  const preferences = readJson(PATHS.preferences) || {};
  const opencode = readJson(PATHS.opencode) || {};
  return {
    settings: { ...omit(settings, ['projects']), ...preferences },
    mcp: mcpMap(opencode),
    opencode: omit(opencode, ['mcp']),
    skills: list(PATHS.skills).filter((e) => e.isDirectory()).map((e) => e.name),
    agents: walkFiles(PATHS.agents),
    commands: walkFiles(PATHS.commands),
    instructions: isFile(PATHS.instructions),
  };
}

function bundleState(dir) {
  const manifest = readJson(bundleFile(dir, 'manifest.json'));
  if (!manifest || manifest.format !== FORMAT) return null;
  const settingsFiles = [
    readJson(bundleFile(dir, 'settings/settings.json')),
    readJson(bundleFile(dir, 'settings/preferences.json')),
  ].filter(Boolean);
  const opencodeDoc = readJson(bundleFile(dir, 'opencode/opencode.json')) || {};
  return {
    manifest,
    settings: Object.assign({}, ...settingsFiles),
    mcp: mcpMap(opencodeDoc),
    opencode: omit(opencodeDoc, ['mcp']),
    skills: manifest.groups.skills?.names || [],
    agents: manifest.groups.agents?.names || [],
    commands: manifest.groups.commands?.names || [],
    instructions: !!manifest.groups.instructions,
  };
}

function compare(kind, localNames, bundleNames) {
  const local = new Set(localNames);
  const incoming = new Set(bundleNames);
  return {
    added: [...incoming].filter((n) => !local.has(n)),
    conflict: [...incoming].filter((n) => local.has(n)),
    onlyLocal: [...local].filter((n) => !incoming.has(n)),
  };
}

export function inventory(bundlePath) {
  const local = localState();
  const bundles = list(ROOT)
    .filter((e) => e.isFile() && e.name.startsWith(BUNDLE_PREFIX) && e.name.endsWith('.zip'))
    .map((e) => e.name)
    .sort()
    .reverse()
    .map((name) => `~/${path.relative(HOME, path.join(ROOT, name))}`);

  const result = {
    home: HOME,
    root: HOME,
    groups: GROUPS,
    paths: {
      settings: `~/${path.relative(HOME, PATHS.settings)}`,
      opencode: `~/${path.relative(HOME, PATHS.opencode)}`,
      skills: `~/${path.relative(HOME, PATHS.skills)}`,
      agents: `~/${path.relative(HOME, PATHS.agents)}`,
      commands: `~/${path.relative(HOME, PATHS.commands)}`,
      instructions: `~/${path.relative(HOME, PATHS.instructions)}`,
    },
    bundles,
    local: {
      settings: Object.keys(local.settings).length,
      mcp: Object.keys(local.mcp).length,
      opencode: Object.keys(local.opencode).length,
      skills: local.skills.length,
      agents: local.agents.length,
      commands: local.commands.length,
      instructions: local.instructions ? 1 : 0,
    },
    bundle: null,
  };

  if (!bundlePath) return result;
  return withBundle(bundlePath, (dir) => {
    const state = bundleState(dir);
    if (!state) {
      result.error = `No bundle manifest in ${bundlePath}`;
      return result;
    }
    result.bundle = {
      path: prettyPath(bundlePath),
      createdAt: state.manifest.createdAt,
      groups: state.manifest.groups,
      stripped: state.manifest.stripped || [],
      diff: {
        settings: diffKeys(local.settings, state.settings),
        mcp: diffKeys(local.mcp, state.mcp),
        opencode: diffKeys(local.opencode, state.opencode),
        skills: compare('tree', local.skills, state.skills),
        agents: compare('tree', local.agents, state.agents),
        commands: compare('tree', local.commands, state.commands),
        instructions: {
          added: state.instructions && !local.instructions ? ['AGENTS.md'] : [],
          conflict: state.instructions && local.instructions ? ['AGENTS.md'] : [],
          onlyLocal: [],
        },
      },
    };
    return result;
  });
}

function expandHome(p) {
  const text = String(p || '').trim();
  if (!text) return '';
  if (text === '~') return HOME;
  if (text.startsWith('~/')) return path.join(HOME, text.slice(2));
  return path.resolve(text);
}

// ---------- import ----------

function applySettingsGroup(dir, mode, counts, stripped) {
  for (const [name, file] of [['settings', PATHS.settings], ['preferences', PATHS.preferences]]) {
    const from = bundleFile(dir, `settings/${name}.json`);
    if (!isFile(from)) continue;
    const incoming = readJson(from);
    if (!incoming) continue;
    const local = readJson(file) || {};
    const next = mode === 'replace' ? incoming : mergeJson(local, incoming, mode);
    const before = isPlainObject(local) ? local : {};
    for (const k of Object.keys(next)) {
      if (!(k in before)) counts.added += 1;
      else if (JSON.stringify(before[k]) !== JSON.stringify(next[k])) counts.updated += 1;
    }
    if (mode === 'replace') {
      counts.removed += Object.keys(before).filter((k) => !(k in next)).length;
    }
    // A local settings.json keeps its machine facts, such as projects, when the bundle carries none.
    const merged =
      mode === 'replace' && name === 'settings' && local.projects !== undefined
        ? { ...next, projects: local.projects }
        : next;
    writeJson(file, merged);
  }
  return counts;
}

function applyJsonGroup(dir, mode, counts, id) {
  const from = bundleFile(dir, 'opencode/opencode.json');
  if (!isFile(from)) return counts;
  const incoming = readJson(from) || {};
  const local = readJson(PATHS.opencode) || {};
  const key = id === 'mcp' ? 'mcp' : null;

  let next;
  if (key) {
    const before = mcpMap(local);
    const part = mcpMap(incoming);
    const result = mode === 'replace' ? part : mergeJson(before, part, mode);
    if (mcpNested(local) || mcpNested(incoming)) {
      const outer = mcpNested(local) ? local.mcp : incoming.mcp;
      next = { ...local, mcp: { ...omit(outer, ['servers']), servers: result } };
    } else {
      next = { ...local, mcp: result };
    }
    for (const k of Object.keys(result)) {
      if (!(k in before)) counts.added += 1;
      else if (JSON.stringify(before[k]) !== JSON.stringify(result[k])) counts.updated += 1;
    }
    if (mode === 'replace') counts.removed += Object.keys(before).filter((k) => !(k in result)).length;
  } else {
    const before = omit(local, ['mcp']);
    const part = omit(incoming, ['mcp']);
    next = mode === 'replace' ? { ...part } : mergeJson(local, part, mode);
    if (local.mcp !== undefined) next.mcp = local.mcp;
    for (const k of Object.keys(part)) {
      if (!(k in before)) counts.added += 1;
      else if (JSON.stringify(before[k]) !== JSON.stringify(part[k])) counts.updated += 1;
    }
    if (mode === 'replace') counts.removed += Object.keys(before).filter((k) => !(k in part)).length;
  }
  writeJson(PATHS.opencode, next);
  return counts;
}

function localTopNames(dir, id) {
  const p = PATH_BY_ID[id];
  if (id === 'skills') return list(p).filter((e) => e.isDirectory()).map((e) => e.name);
  return walkFiles(p);
}

const PATH_BY_ID = { skills: PATHS.skills, agents: PATHS.agents, commands: PATHS.commands };

function applyTreeGroup(dir, mode, counts, id) {
  const target = PATH_BY_ID[id];
  const source = bundleFile(dir, `opencode/${id}`);
  if (!isDir(source)) return counts;
  const incoming = id === 'skills' ? list(source).filter((e) => e.isDirectory()).map((e) => e.name) : walkFiles(source);
  const localNames = localTopNames(dir, id);
  const localSet = new Set(localNames);
  const incomingSet = new Set(incoming);

  for (const name of incoming) {
    const clean = safeRel(name);
    if (!clean) continue;
    const exists = localSet.has(name);
    if (mode === 'add' && exists) continue;
    if (id === 'skills') {
      const srcDir = bundleFile(source, clean);
      for (const rel of walkFiles(srcDir)) {
        copyFile(path.join(srcDir, rel), path.join(target, clean, rel));
      }
    } else {
      copyFile(bundleFile(source, clean), path.join(target, clean));
    }
    if (exists) counts.updated += 1;
    else counts.added += 1;
  }

  if (mode === 'replace') {
    for (const name of localNames) {
      if (incomingSet.has(name)) continue;
      const clean = safeRel(name);
      if (!clean) continue;
      fs.rmSync(path.join(target, clean), { recursive: true, force: true });
      counts.removed += 1;
    }
  }
  return counts;
}

function applyInstructions(dir, mode, counts) {
  const from = bundleFile(dir, 'opencode/AGENTS.md');
  if (!isFile(from)) return counts;
  if (mode !== 'replace') return counts;
  const existed = isFile(PATHS.instructions);
  writeText(PATHS.instructions, fs.readFileSync(from));
  if (existed) counts.updated += 1;
  else counts.added += 1;
  return counts;
}

function prettyPath(p) {
  const abs = expandHome(p);
  return abs.startsWith(HOME + path.sep) ? `~/${path.relative(HOME, abs)}` : abs;
}

export function importConfig(bundlePath, decisions = {}) {
  return withBundle(bundlePath, (dir) => {
  const state = bundleState(dir);
  if (!state) throw new Error(`No bundle manifest in ${bundlePath}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(ROOT, `${BACKUP_PREFIX}${stamp}.zip`);
  exportZip(backupDir, {
    include: { settings: true, mcp: true, opencode: true, skills: true, agents: true, commands: true, instructions: true },
    includeSecrets: true,
  });

  const results = {};
  const available = new Set(Object.keys(state.manifest.groups || {}));
  for (const group of GROUPS) {
    const mode = decisions[group.id] || 'skip';
    const counts = { added: 0, updated: 0, removed: 0 };
    if (mode === 'skip') {
      results[group.id] = { mode, ...counts, skipped: true };
      continue;
    }
    if (!available.has(group.id)) {
      results[group.id] = { mode, ...counts, error: 'the bundle does not carry this group' };
      continue;
    }
    if (group.id === 'settings') applySettingsGroup(dir, mode, counts);
    else if (group.id === 'mcp' || group.id === 'opencode') applyJsonGroup(dir, mode, counts, group.id);
    else if (group.kind === 'tree') applyTreeGroup(dir, mode, counts, group.id);
    else if (group.id === 'instructions') applyInstructions(dir, mode, counts);
    results[group.id] = { mode, ...counts };
  }

  return {
    backup: prettyPath(backupDir),
    results,
  };
  });
}

// ---------- http ----------

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 4_000_000) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

export function createServer(token = '') {
  return http.createServer(async (req, res) => {
    if (token && req.headers.authorization !== `Bearer ${token}`) return json(res, 401, { error: 'unauthorized' });
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    try {
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true });
      if (req.method === 'POST' && url.pathname === '/inventory') {
        const body = await readBody(req);
        return json(res, 200, inventory(body.bundle));
      }
      if (req.method === 'POST' && url.pathname === '/export') {
        const body = await readBody(req);
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const target = body.path ? expandHome(body.path) : path.join(ROOT, `${BUNDLE_PREFIX}${stamp}.zip`);
        const result = exportZip(target, body);
        return json(res, 200, {
          dir: prettyPath(result.file),
          groups: Object.keys(result.manifest.groups),
          stripped: result.manifest.stripped,
        });
      }
      if (req.method === 'POST' && url.pathname === '/import') {
        const body = await readBody(req);
        return json(res, 200, importConfig(body.bundle, body.decisions || {}));
      }
      return json(res, 404, { error: 'not found' });
    } catch (error) {
      return json(res, 500, { error: String(error && error.message ? error.message : error) });
    }
  });
}

if (process.env.OPENCHAMBER_SERVICE_PORT) {
  const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN || '';
  createServer(token).listen(port, '127.0.0.1', () => {
    process.stdout.write(`config-sync service on ${port}\n`);
  });
}
