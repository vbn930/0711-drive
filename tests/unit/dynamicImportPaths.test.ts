import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const roots = ['scripts', 'tools', 'src'];
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === 'node_modules' ? [] : files(path.join(dir, e.name)))
    : /\.(?:[cm]?js|ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : []);

function dynamicImports(source: string): string[] {
  const found: string[] = [];
  for (const m of source.matchAll(/\bimport\s*\(/g)) {
    const start = m.index! + m[0].length;
    let i = start, depth = 1, quote = '';
    for (; i < source.length && depth > 0; i++) {
      const c = source[i];
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; }
      else if (c === "'" || c === '"' || c === '`') quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    found.push(source.slice(start, i - 1).trim());
  }
  return found;
}

const literal = (arg: string): boolean => /^(?:"[^"\\]*"|'[^'\\]*'|`[^`$\\]*`)$/.test(arg);
const fileUrl = (arg: string): boolean => /pathToFileURL|file:\/\/|\.href\b|new URL\b/.test(arg);

describe('dynamic import paths', () => {
  it('uses file URLs for file-system paths', () => {
    const bad: string[] = [];
    for (const root of roots) for (const file of files(root)) {
      for (const arg of dynamicImports(fs.readFileSync(file, 'utf8'))) {
        if (!literal(arg) && !fileUrl(arg)) bad.push(`${file}: import(${arg})`);
      }
    }
    expect(bad).toEqual([]);
  });
});
