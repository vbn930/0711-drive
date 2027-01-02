#!/usr/bin/env node
/**
 * Builds assets/world/signs/signs.json from the private research file and a
 * pinned OSM XML extract. Only read lines, sizes and colours are taken from the
 * research file; positions come from scripts/signs/placements.mjs.
 *
 *   node scripts/build-signs.mjs --signs <campus-signs.json> --osm <campus.osm> [--check | --update-osm]
 * --check compares bytes without writing. --update-osm explicitly moves the pinned snapshot.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { latLonToWorld } from './build-roads.mjs';
import { productionPanels } from './signs/text.mjs';
import { PLACEMENTS, UNPLACED } from './signs/placements.mjs';
import { createPlacer } from './signs/solve.mjs';
import { furnitureObstacles } from './signs/clearance.mjs';
import { loadGameTerrain } from './world/game-terrain.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(ROOT, 'assets', 'world', 'signs', 'signs.json');

export function parseOsm(xml) {
  const nodes = new Map();
  const ways = [];
  const tags = (body = '') => Object.fromEntries([...body.matchAll(/<tag k="([^"]*)" v="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  for (const m of xml.matchAll(/<node ([^>]*?)(\/>|>([\s\S]*?)<\/node>)/g)) {
    const id = /\bid="(\d+)"/.exec(m[1])[1];
    const [x, z] = latLonToWorld(+/lat="([^"]+)"/.exec(m[1])[1], +/lon="([^"]+)"/.exec(m[1])[1]);
    nodes.set(id, { id, x, z, tags: tags(m[3]) });
  }
  for (const m of xml.matchAll(/<way ([^>]*?)>([\s\S]*?)<\/way>/g)) {
    const pts = [...m[2].matchAll(/<nd ref="(\d+)"/g)].map((r) => nodes.get(r[1])).filter(Boolean);
    ways.push({ id: /\bid="(\d+)"/.exec(m[1])[1], pts, tags: tags(m[2]) });
  }
  return { nodes, ways };
}

const round = (v) => Math.round(v * 100) / 100;

export function auditResearchCoverage(research, gameSigns, unplaced = UNPLACED) {
  const errors = [];
  const records = new Map(research.signs.map((entry) => [entry.id, entry]));
  const present = new Set();
  for (const sign of gameSigns) {
    if (sign.type === 'parody_mesh') continue;
    present.add(sign.id);
    const entry = records.get(sign.id);
    if (!entry) {
      errors.push(`game sign ${sign.id} has no private research record`);
      continue;
    }
    const expected = productionPanels(entry.lines).panels.flatMap((panel) => panel.lines.map((line) => line.text).filter(Boolean));
    const actual = sign.panels.flatMap((panel) => panel.lines.map((line) => line.text).filter(Boolean));
    if (expected.length !== actual.length || expected.some((text, i) => text !== actual[i])) {
      errors.push(`game lines of ${sign.id} do not match the private lines with state read`);
    }
  }
  for (const entry of research.signs) {
    const complete = entry.lines.length > 0 && entry.lines.every((line) => line.status === 'read' || line.state === 'read');
    if (complete && !present.has(entry.id) && !unplaced[entry.id]) {
      errors.push(`complete private sign ${entry.id} is absent from the game without a written reason`);
    }
  }
  return errors;
}

export function buildSigns({ research, osm, world }) {
  const place = createPlacer({ osm, ...world });
  const signs = [];
  const omitted = [];
  const poleSpots = new Map();
  for (const source of research.signs) {
    const { id, type } = source;
    const { panels, readLines } = productionPanels(source.lines);
    if (readLines === 0) {
      omitted.push({ id, type, reason: 'no line is confirmed (status read)' });
      continue;
    }
    if (UNPLACED[id]) {
      omitted.push({ id, type, reason: UNPLACED[id] });
      continue;
    }
    const rule = PLACEMENTS[id];
    if (!rule) {
      omitted.push({ id, type, reason: 'no placement rule' });
      continue;
    }
    const size = source.size_estimate_m;
    let spot;
    if (rule.pole && poleSpots.has(rule.pole)) {
      spot = poleSpots.get(rule.pole);
    } else {
      spot = place(rule, size, type);
      if (spot && rule.pole) poleSpots.set(rule.pole, spot);
    }
    if (!spot) {
      omitted.push({ id, type, reason: 'no clear spot near its mapped anchor' });
      continue;
    }
    signs.push({
      id,
      type,
      x: round(spot.x),
      z: round(spot.z),
      yaw: round(spot.yaw),
      facing: 'estimated',
      mount: spot.mount,
      ...(spot.elevation === undefined ? {} : { elevation: spot.elevation }),
      width: round(spot.width ?? size.width),
      height: size.height,
      totalHeight: size.total_height,
      ...(rule.panelShift === undefined ? {} : { panelShiftM: rule.panelShift }),
      ...(rule.omitPost ? { omitPost: true } : {}),
      colours: source.colors ?? source.colours,
      position: { method: spot.method, accuracyM: rule.accuracy },
      ...(rule.plates ? { plates: rule.plates.map((name) => ({ yaw: round(place.roadFacing(name, spot)) })) } : {}),
      panels,
    });
  }
  return { signs, omitted };
}

/** Gameplay terrain height (packed terrain plus detail refinement). */
function terrainSampler() {
  const { heightAt } = loadGameTerrain(ROOT);
  return (x, z) => heightAt(x, z) ?? 0;
}

export function loadWorld() {
  const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
  return {
    heightAt: terrainSampler(),
    roads: read('assets/world/roads.json'),
    colliders: read('assets/world/colliders.json'),
    vegetation: read('assets/world/vegetation.json'),
    map: read('src/data/campus-map.json'),
    furniture: furnitureObstacles(read('assets/world/street-furniture.json')),
  };
}

async function main() {
  const arg = (name) => {
    const at = process.argv.indexOf(`--${name}`);
    if (at < 0 || !process.argv[at + 1]) throw new Error(`Missing --${name} <file>`);
    return process.argv[at + 1];
  };
  const check = process.argv.includes('--check');
  const previous = fs.existsSync(OUTPUT) ? fs.readFileSync(OUTPUT) : undefined;
  const haveParodySource=fs.existsSync(path.join(ROOT,'data/signs/parody/placements.json'));
  const parodies=haveParodySource?(await import('./signs/parody.mjs')).buildParodies(ROOT):[];
  const serialize = asset => Buffer.from(`${JSON.stringify(asset)}\n`.replace(/\{"id"/g, '\n{"id"'));
  if (process.argv.includes('--parody-only')) {
    if (!previous||!haveParodySource) throw Error('Existing committed sign data and approved parody source are required');
    const asset=JSON.parse(previous.toString('utf8'));
    asset.signs=asset.signs.filter(s=>s.type!=='parody_mesh').concat(parodies);
    const rendered=serialize(asset);
    if(check){if(!previous.equals(rendered))throw Error('Parody signs differ from approved SVG/placement source');}
    else fs.writeFileSync(OUTPUT,rendered);
    console.log(`Approved parody signs: ${parodies.length} active, ${6-parodies.length} prepared/deferred. ${check?'Byte-identical check passed.':''}`);
    return;
  }
  const updateOsm = process.argv.includes('--update-osm');
  if (check && updateOsm) throw new Error('--check and --update-osm cannot be combined');
  const xml = fs.readFileSync(arg('osm'));
  const osmXmlSha256 = crypto.createHash('sha256').update(xml).digest('hex').toUpperCase();
  const expected = previous && JSON.parse(previous.toString('utf8')).sources?.osmXmlSha256;
  if (!updateOsm && (typeof expected !== 'string' || expected.toUpperCase() !== osmXmlSha256)) {
    throw new Error(`Signs OSM snapshot mismatch: expected ${expected ?? '(none)'}, got ${osmXmlSha256}. Use the matching raw extract, or --update-osm for an intentional source update.`);
  }
  const research = JSON.parse(fs.readFileSync(arg('signs'), 'utf8'));
  const { signs, omitted } = buildSigns({ research, osm: parseOsm(xml.toString('utf8')), world: loadWorld() });
  const generatedErrors = auditResearchCoverage(research, signs);
  const asset = {
    schema: 'campus-signs-game/0.1',
    license: 'ODbL 1.0',
    attribution: '© OpenStreetMap contributors; building outlines: LGL, www.lgl-bw.de, dl-de/by-2-0',
    sources: {
      positions: 'OpenStreetMap streets, house numbers, entrances and stops; LGL LoD2 footprints',
      osmXmlSha256,
      text: 'Wording of the physical signs, typeset anew; unconfirmed lines are blank',
    },
    signs: signs.concat(parodies),
  };
  const rendered = serialize(asset);
  if (check) {
    const errors = [];
    if (previous) {
      try {
        const committed = JSON.parse(previous.toString('utf8'));
        if (Array.isArray(committed.signs)) errors.push(...auditResearchCoverage(research, committed.signs));
      } catch (error) {
        errors.push(`committed sign asset is unreadable: ${String(error.message ?? error)}`);
      }
    }
    errors.push(...generatedErrors);
    if (!previous?.equals(rendered)) errors.unshift('Signs differ from committed asset (no files changed)');
    if (errors.length) throw new Error(errors.join('; '));
    console.log('Signs match the pinned asset byte for byte');
  } else {
    if (generatedErrors.length) throw new Error(generatedErrors.join('; '));
    fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
    fs.writeFileSync(OUTPUT, rendered);
  }
  const counts = {};
  for (const s of signs) counts[s.type] = (counts[s.type] ?? 0) + 1;
  console.log(`${signs.length} signs`, counts);
  for (const o of omitted) console.log('omitted', o.id, o.type, '-', o.reason);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
