import { resolveCard } from './presets.js';
function normalize(path, from = '') {
  if (typeof path !== 'string' || !path.trim() || path.startsWith('/') || /[\\:%?#\u0000]/.test(path)) {
    throw new Error('Invalid local card path: ' + String(path));
  }
  const parts = from.split('/').filter(Boolean); if (from) parts.pop();
  for (const piece of path.split('/')) {
    if (!piece || piece === '.') continue;
    if (piece === '..') {
      if (!parts.length) throw new Error('Card path escapes cards directory: ' + path);
      parts.pop();
    } else parts.push(piece);
  }
  const key = parts.join('/');
  if (!key.endsWith('.json')) throw new Error('Card path must end in .json: ' + path);
  return key;
}
/** Load and resolve local card inheritance, caching only successful completed resolutions. */
export function createCardLoader(readRaw) {
  const resolved = new Map();
  async function visit(path, ancestry) {
    if (ancestry.includes(path)) throw new Error('Card extends cycle: ' + [...ancestry, path].join(' -> '));
    if (resolved.has(path)) return resolved.get(path);
    const raw = await readRaw(path);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid or missing card: ' + path);
    let baseCard = null;
    if (raw.extends !== undefined) {
      if (typeof raw.extends !== 'string' || !raw.extends.trim()) throw new Error('Invalid extends in ' + path);
      baseCard = await visit(normalize(raw.extends, path), [...ancestry, path]);
    }
    const card = resolveCard(raw, { baseCard });
    resolved.set(path, card);
    return card;
  }
  return (path) => visit(normalize(path), []);
}
