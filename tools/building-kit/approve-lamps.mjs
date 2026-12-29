#!/usr/bin/env node
// Explicit night-glow approval: print what changed, then write the new fingerprint with --approve --note.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listIds, loadConfig } from './lib/config.mjs';
import { readGlb } from './lib/glb.mjs';
import { fingerprintDiff, glowFingerprint } from './lib/verify.mjs';

const BUILDINGS = fileURLToPath(new URL('./buildings/', import.meta.url));
const slim = (f) => ({ areaM2: f.areaM2, triangles: f.triangles, hash: f.hash });
const describe = (f) => `${f.areaM2.toFixed(4)} m², ${f.triangles} triangles, hash ${f.hash.slice(0, 12)}`;

export function lampChanges(approved, current, newNote) {
  if (!approved) {
    if (current.near.triangles === 0 && current.far.triangles === 0) return [];
    return [`not approved: near ${describe(current.near)}, far ${describe(current.far)}`];
  }
  const changes = [
    ...fingerprintDiff('near', approved.near, current.near),
    ...fingerprintDiff('far', approved.far, current.far),
  ];
  if (newNote !== undefined && newNote !== approved.note) {
    changes.push(`note ${JSON.stringify(approved.note)} -> ${JSON.stringify(newNote)}`);
  }
  return changes;
}

/** Replace or insert a pretty-printed JSON key without touching the rest of the file. */
export function setConfigKey(text, key, val) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const formatKey = (value, comma) => `  ${JSON.stringify(key)}: ${JSON.stringify(value, null, 2).replace(/\n/g, nl + '  ')}${comma ? ',' : ''}${nl}`;
  const marker = `${nl}  ${JSON.stringify(key)}:`;
  const start = text.indexOf(marker);
  if (start >= 0) {
    const colon = start + marker.length - 1;
    let valueStart = colon + 1;
    while (/\s/.test(text[valueStart])) valueStart++;
    const open = text[valueStart], close = open === '{' ? '}' : open === '[' ? ']' : null;
    if (!close) throw new Error(`expected an object or array for "${key}"`);
    let depth = 0, inString = false, escape = false, end = -1;
    for (let i = valueStart; i < text.length; i++) {
      const c = text[i];
      if (inString) {
        if (escape) escape = false;
        else if (c === '\\') escape = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === open) depth++;
      else if (c === close && --depth === 0) { end = i + 1; break; }
    }
    if (end < 0) throw new Error(`unterminated value for "${key}"`);
    const comma = text[end] === ',';
    const next = end + (comma ? 1 : 0);
    return text.slice(0, start) + nl + formatKey(val, comma).slice(0, -nl.length) + text.slice(next);
  }
  const views = text.indexOf(`${nl}  "views":`);
  if (views >= 0) return text.slice(0, views) + nl + formatKey(val, true).slice(0, -nl.length) + text.slice(views);
  const close = text.lastIndexOf(`${nl}}`);
  if (close < 0) throw new Error('config object is not closed');
  let before = text.slice(0, close), trimmed = before.trimEnd();
  if (trimmed && !trimmed.endsWith(',') && !trimmed.endsWith('{')) {
    const ws = before.match(/\s*$/)[0];
    before = before.slice(0, before.length - ws.length) + ',' + ws;
  }
  return before + nl + formatKey(val, false).slice(0, -nl.length) + text.slice(close);
}

function currentFingerprint(config) {
  return {
    near: slim(glowFingerprint(readGlb(config.files.near))),
    far: slim(glowFingerprint(readGlb(config.files.far))),
  };
}

function usage(text) {
  console.error(text);
  console.error('usage: node tools/building-kit/approve-lamps.mjs <building|all> [--approve --note "what glows and that the night picture must be looked at"]');
  process.exit(2);
}

function main() {
  const args = process.argv.slice(2);
  let approve = false, note = null, target = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--approve') approve = true;
    else if (a === '--note') {
      if (note !== null || i + 1 >= args.length) usage('--note needs one argument');
      note = args[++i];
    } else if (a.startsWith('-')) usage(`unknown option ${a}`);
    else {
      if (target !== null) usage('only one building id or all');
      target = a;
    }
  }
  if (target === null) usage('missing building id or all');
  if (approve) {
    if (note === null || note.trim().length <= 10 || /[\r\n]/.test(note)) {
      usage('--approve needs --note, one line longer than 10 characters, describing the glowing faces');
    }
  } else if (note !== null) usage('--note is only used with --approve');
  let exitCode = 0;
  const ids = target === 'all' ? listIds() : [target];
  for (const id of ids) {
    if (id === 'arena2036') {
      console.log('arena2036: night glow is a known fault (textile sails, solar panels and frames); never approve it, fix the model instead');
      if (target === 'arena2036') exitCode = 1;
      continue;
    }
    let config, current, raw, file;
    try {
      config = loadConfig(id);
      file = path.join(BUILDINGS, `${id}.json`);
      current = currentFingerprint(config);
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      console.error(`${id}: ${error.message}`);
      exitCode = 1;
      continue;
    }
    const approved = raw.lampFingerprint;
    const changes = lampChanges(approved, current, approve ? note : undefined);
    if (approve) {
      if (!approved && current.near.triangles === 0 && current.far.triangles === 0) {
        console.log(`${id}: no glowing faces; nothing to approve`);
        continue;
      }
      if (approved && !changes.length && approved.note === note) {
        console.log(`${id}: unchanged (near ${describe(current.near)}, far ${describe(current.far)}; note: ${note})`);
        continue;
      }
      for (const line of changes) console.log(`${id}: ${line}`);
      if (!changes.length) console.log(`${id}: fingerprint unchanged, updating note`);
      const text = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, setConfigKey(text, 'lampFingerprint', { note, near: current.near, far: current.far }));
      console.log(`${id}: approved fingerprint written (near ${describe(current.near)}, far ${describe(current.far)}; note: ${note})`);
    } else if (changes.length) {
      for (const line of changes) console.log(`${id}: ${line}`);
      console.log(`${id}: not approved; run again with --approve --note "..." to approve this fingerprint`);
      exitCode = 1;
    } else if (!approved && current.near.triangles === 0 && current.far.triangles === 0) {
      console.log(`${id}: no glowing faces; nothing to approve`);
    } else {
      console.log(`${id}: unchanged (near ${describe(current.near)}, far ${describe(current.far)}; note: ${approved.note})`);
    }
  }
  process.exitCode = exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
