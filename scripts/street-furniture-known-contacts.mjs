import fs from 'node:fs';
import path from 'node:path';
import { furniturePieceId } from './build-street-furniture.mjs';

export const KNOWN_CONTACTS_SCHEMA = 'world-placement-known-contacts/1';
export const KNOWN_CONTACTS_FILE = 'data/world-placement-known-contacts.json';

function plain(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

export function readKnownContacts(root) {
  const file = path.join(root, KNOWN_CONTACTS_FILE);
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`known contacts unavailable (${KNOWN_CONTACTS_FILE}): ${String(error.message ?? error)}`);
  }
  if (!plain(doc) || doc.schema !== KNOWN_CONTACTS_SCHEMA || !plain(doc.pieces)) {
    throw new Error(`invalid known contacts file ${KNOWN_CONTACTS_FILE}`);
  }
  for (const [id, contacts] of Object.entries(doc.pieces)) {
    if (typeof id !== 'string' || !id || !plain(contacts)) throw new Error(`invalid known contacts piece ${id}`);
    for (const [key, entry] of Object.entries(contacts)) {
      if (typeof key !== 'string' || !key || !plain(entry) || typeof entry.depthM !== 'number' || !Number.isFinite(entry.depthM)) {
        throw new Error(`invalid known contact ${id} ${key}`);
      }
    }
  }
  const assetFile = path.join(root, 'assets/world/street-furniture.json');
  let asset;
  try {
    asset = JSON.parse(fs.readFileSync(assetFile, 'utf8'));
  } catch (error) {
    throw new Error(`known contacts cannot verify piece ids against street-furniture.json: ${String(error.message ?? error)}`);
  }
  if (!plain(asset?.zones)) throw new Error('known contacts cannot verify piece ids: invalid street-furniture.json');
  const ids = new Set();
  for (const rows of Object.values(asset.zones)) {
    if (!Array.isArray(rows)) throw new Error('known contacts cannot verify piece ids: invalid street-furniture zones');
    for (const row of rows) ids.add(furniturePieceId(row));
  }
  const orphans = Object.keys(doc.pieces).filter((id) => !ids.has(id));
  if (orphans.length) {
    throw new Error(`known contacts reference unknown furniture id ${orphans[0]}${orphans.length > 1 ? ` (${orphans.length} orphan ids)` : ''}`);
  }
  return doc.pieces;
}

export function writeKnownContacts(root, pieces) {
  const sorted = Object.fromEntries(Object.keys(pieces).sort().map((id) => [
    id,
    Object.fromEntries(Object.keys(pieces[id]).sort().map((key) => [
      key,
      { depthM: Math.round(pieces[id][key].depthM * 1e6) / 1e6 },
    ])),
  ]));
  const file = path.join(root, KNOWN_CONTACTS_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ schema: KNOWN_CONTACTS_SCHEMA, pieces: sorted }, null, 2)}\n`, 'utf8');
}

export function knownContact(pieces, pieceId, checkName, featureKey) {
  return pieces?.[pieceId]?.[`${checkName}|${featureKey}`] ?? null;
}
