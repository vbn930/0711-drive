#!/usr/bin/env node
// Explicit night-glow approval: print what changed before writing the new fingerprint.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listIds, loadConfig } from './lib/config.mjs';
import { readGlb } from './lib/glb.mjs';
import { fingerprintDiff, glowFingerprint, glowLimitError } from './lib/verify.mjs';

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
    near: glowFingerprint(readGlb(config.files.near)),
    far: glowFingerprint(readGlb(config.files.far)),
  };
}

function usage(text) {
  console.error(text);
  console.error('usage: node tools/building-kit/approve-lamps.mjs <building|all> [--approve --part "named building part" --reason "why the part lights up"]');
  process.exit(2);
}

function main() {
  const args = process.argv.slice(2);
  let approve = false, part = null, reason = null, target = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--approve') approve = true;
    else if (a === '--part' || a === '--reason') {
      if (i + 1 >= args.length || args[i + 1].startsWith('-')) usage(`${a} needs one argument`);
      if (a === '--part' && part === null) part = args[++i].trim();
      else if (a === '--reason' && reason === null) reason = args[++i].trim();
      else usage(`duplicate ${a}`);
    } else if (a.startsWith('-')) usage(`unknown option ${a}`);
    else {
      if (target !== null) usage('only one building id or all');
      target = a;
    }
  }
  if (target === null) usage('missing building id or all');
  if (approve) {
    if (target === 'all') usage('approve one building at a time');
    if (!part || !reason || part.length < 3 || reason.length <= 10 || /[:\r\n]/.test(part) || /[\r\n]/.test(reason)) {
      usage('--approve needs a named --part and a one-line --reason explaining why it glows');
    }
  } else if (part !== null || reason !== null) usage('--part and --reason are only used with --approve');
  const note = approve ? `${part}: ${reason}` : null;
  let exitCode = 0;
  const ids = target === 'all' ? listIds() : [target];
  for (const id of ids) {
    let config, current, raw, file;
    try {
      config = loadConfig(id);
      file = path.join(BUILDINGS, `${id}.json`);
      current = currentFingerprint(config);
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const error = glowLimitError(config, current.near, current.far);
      if (error) throw new Error(error);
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
      fs.writeFileSync(file, setConfigKey(text, 'lampFingerprint', { note, near: slim(current.near), far: slim(current.far) }));
      console.log(`${id}: approved fingerprint written (near ${describe(current.near)}, far ${describe(current.far)}; note: ${note})`);
    } else if (changes.length) {
      for (const line of changes) console.log(`${id}: ${line}`);
      console.log(`${id}: not approved; use --approve --part "..." --reason "..." after reviewing the glowing geometry`);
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
