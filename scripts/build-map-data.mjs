import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const RAW_XML_PATH = path.resolve('data/osm/campus-raw.osm.xml');
const EXTRACT_PATH = path.resolve('data/osm/campus-extract.json');
const SOURCE_PATH = path.resolve('data/osm/SOURCE.json');
const OUTPUT_MAP_PATH = path.resolve('src/data/campus-map.json');

export const ORIGIN_LAT = 48.7478;
export const ORIGIN_LON = 9.1050;
export const SCALE_X = 73322;
export const SCALE_Z = -111195;

const LOOP_WAY_IDS = [
  '287716231', '1138766954', '356963671', '356963670', '337472854',
  '143024318', '337472861', '145030242', '151356365', '151356366',
  '337469791', '21398662', '382351596', '1045533743', '1045533742', '287716232',
];
const SPUR_WAY_ID = '4443115';
const GATE_NODE_ID = '13426687399';

const LANDMARK_WAYS = {
  '23691955': { key: 'internationales_zentrum', name: 'Internationales Zentrum', address: 'Pfaffenwaldring 60', height: 13.5, style: 'iz' },
  '23691949': { key: 'nwz_ii', name: 'Naturwissenschaftliches Zentrum II', address: 'Pfaffenwaldring 57', height: 32, style: 'nwz' },
  '23691950': { key: 'nwz_i', name: 'NWZ I Chemie', address: 'Pfaffenwaldring 55', height: 27, style: 'nwz' },
  '23691951': { key: 'audimax', name: 'Hörsaalzentrum / Audimax', address: 'Pfaffenwaldring 53', height: 11.5, style: 'audimax' },
  '455293193': { key: 'haus_der_studierenden', name: 'Haus der Studierenden', address: 'Pfaffenwaldring 5c', height: 21, style: 'student' },
  '143344326': { key: 'fzi', name: 'Forschungszentrum Informatik', address: 'Pfaffenwaldring 5b', height: 12.5, style: 'campus_blue' },
};

const LANDMARK_RELATIONS = {
  '2922269': {
    key: 'informatik',
    name: 'Fachbereich Informatik',
    address: 'Universitätsstraße 38',
    style: 'informatik',
  },
};

export function project(lat, lon) {
  return [
    +(SCALE_X * (lon - ORIGIN_LON)).toFixed(2),
    +(SCALE_Z * (lat - ORIGIN_LAT)).toFixed(2),
  ];
}

function dist2D(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function pointToSegmentDist(p, a, b) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-9) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / lenSq));
  const px = a[0] + t * dx;
  const pz = a[1] + t * dz;
  return Math.hypot(p[0] - px, p[1] - pz);
}

function pointToPolylineDist(p, pts) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const d = pointToSegmentDist(p, pts[i - 1], pts[i]);
    if (d < best) best = d;
  }
  return best;
}

function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1];
    const xj = poly[j][0], zj = poly[j][1];
    const intersect = (zi > p[1]) !== (zj > p[1]) &&
      p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function polygonArea(poly) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    area += x1 * z2 - x2 * z1;
  }
  return Math.abs(area) * 0.5;
}

export function polygonCentroid(poly) {
  let doubleArea = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    const cross = x1 * z2 - x2 * z1;
    doubleArea += cross;
    cx += (x1 + x2) * cross;
    cz += (z1 + z2) * cross;
  }
  if (Math.abs(doubleArea) >= 1e-6) {
    return [+(cx / (3 * doubleArea)).toFixed(2), +(cz / (3 * doubleArea)).toFixed(2)];
  }
  let vx = 0;
  let vz = 0;
  for (const [x, z] of poly) {
    vx += x;
    vz += z;
  }
  return [+(vx / poly.length).toFixed(2), +(vz / poly.length).toFixed(2)];
}

function polygonBounds(poly) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return [minX, maxX, minZ, maxZ];
}

function simplifyRing(ring, minDist = 1.5) {
  if (ring.length <= 4) return ring;
  const out = [ring[0]];
  for (let i = 1; i < ring.length; i++) {
    if (dist2D(out[out.length - 1], ring[i]) >= minDist) {
      out.push(ring[i]);
    }
  }
  if (out.length > 2 && dist2D(out[0], out[out.length - 1]) < minDist) {
    out.pop();
  }
  return out.length >= 3 ? out : ring;
}

function decodeXmlEntities(str) {
  if (!str.includes('&')) return str;
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function isBuildingTag(value) {
  return typeof value === 'string' && value.length > 0 && value !== 'no';
}

export function isBuildingMultipolygon(rel, ways) {
  if (!rel?.tags || rel.tags.type !== 'multipolygon') return false;
  if (isBuildingTag(rel.tags.building)) return true;
  for (const mem of rel.members || []) {
    if (mem.type === 'way' && mem.role === 'outer') {
      const w = ways.get(mem.ref);
      if (w && isBuildingTag(w.tags?.building)) return true;
    }
  }
  return false;
}

/**
 * Stitches OSM multipolygon member ways (closed ways or open segments) into closed node-ID rings.
 * Each returned ring omits the duplicate closing node ID. Unclosed chains are safely discarded.
 */
export function assembleMultipolygonRings(memberWays) {
  const closedRings = [];
  const openSegments = [];

  for (const w of memberWays) {
    if (!w?.nds || w.nds.length < 2) continue;
    if (w.nds.length >= 4 && w.nds[0] === w.nds[w.nds.length - 1]) {
      closedRings.push(w.nds.slice(0, -1));
    } else if (w.nds[0] !== w.nds[w.nds.length - 1]) {
      openSegments.push([...w.nds]);
    }
  }

  while (openSegments.length > 0) {
    let chain = openSegments.shift();
    let extended = true;
    while (extended && chain[0] !== chain[chain.length - 1]) {
      extended = false;
      for (let i = 0; i < openSegments.length; i++) {
        const seg = openSegments[i];
        const chainStart = chain[0];
        const chainEnd = chain[chain.length - 1];
        const segStart = seg[0];
        const segEnd = seg[seg.length - 1];

        if (segStart === chainEnd) {
          chain = chain.concat(seg.slice(1));
          openSegments.splice(i, 1);
          extended = true;
          break;
        }
        if (segEnd === chainEnd) {
          chain = chain.concat(seg.slice(0, -1).reverse());
          openSegments.splice(i, 1);
          extended = true;
          break;
        }
        if (segEnd === chainStart) {
          chain = seg.slice(0, -1).concat(chain);
          openSegments.splice(i, 1);
          extended = true;
          break;
        }
        if (segStart === chainStart) {
          chain = seg.slice(1).reverse().concat(chain);
          openSegments.splice(i, 1);
          extended = true;
          break;
        }
      }
    }
    if (chain.length >= 4 && chain[0] === chain[chain.length - 1]) {
      closedRings.push(chain.slice(0, -1));
    }
  }

  return closedRings;
}

export function parseRawOsmXml(xml) {
  const nodes = new Map();
  const nodeRe = /<node\s+id="(\d+)"[^>]*lat="([^"]+)"[^>]*lon="([^"]+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/node>)/g;
  let m;
  while ((m = nodeRe.exec(xml))) {
    const tags = {};
    if (m[5]) {
      const tagRe = /<tag k="([^"]+)" v="([^"]*)"\/>/g;
      let tm;
      while ((tm = tagRe.exec(m[5]))) tags[tm[1]] = decodeXmlEntities(tm[2]);
    }
    nodes.set(m[1], {
      id: m[1],
      lat: parseFloat(m[2]),
      lon: parseFloat(m[3]),
      tags,
    });
  }

  const ways = new Map();
  const wayRe = /<way\s+id="(\d+)"[^>]*>([\s\S]*?)<\/way>/g;
  while ((m = wayRe.exec(xml))) {
    const nds = [];
    const ndRe = /<nd ref="(\d+)"\/>/g;
    let nm;
    while ((nm = ndRe.exec(m[2]))) nds.push(nm[1]);
    const tags = {};
    const tagRe = /<tag k="([^"]+)" v="([^"]*)"\/>/g;
    let tm;
    while ((tm = tagRe.exec(m[2]))) tags[tm[1]] = decodeXmlEntities(tm[2]);
    ways.set(m[1], { id: m[1], nds, tags });
  }

  const relations = new Map();
  const relRe = /<relation\s+id="(\d+)"[^>]*>([\s\S]*?)<\/relation>/g;
  while ((m = relRe.exec(xml))) {
    const members = [];
    const memRe = /<member\s+type="([^"]+)"\s+ref="(\d+)"\s+role="([^"]*)"\/>/g;
    let mm;
    while ((mm = memRe.exec(m[2]))) {
      members.push({ type: mm[1], ref: mm[2], role: mm[3] });
    }
    const tags = {};
    const tagRe = /<tag k="([^"]+)" v="([^"]*)"\/>/g;
    let tm;
    while ((tm = tagRe.exec(m[2]))) tags[tm[1]] = decodeXmlEntities(tm[2]);
    relations.set(m[1], { id: m[1], members, tags });
  }

  return { nodes, ways, relations };
}

function numericIdSort(a, b) {
  return Number(a.id) - Number(b.id);
}

function inExtractBbox(lat, lon) {
  const [fx, fz] = project(lat, lon);
  return fx >= -520 && fx <= 560 && fz >= -560 && fz <= 650;
}

function loadExtract() {
  const rawXmlPath = process.env.OSM_RAW_XML_PATH ? path.resolve(process.env.OSM_RAW_XML_PATH) : RAW_XML_PATH;
  if (fs.existsSync(rawXmlPath)) {
    const xmlBuf = fs.readFileSync(rawXmlPath);
    const sha256 = crypto.createHash('sha256').update(xmlBuf).digest('hex').toUpperCase();
    const { nodes, ways, relations } = parseRawOsmXml(xmlBuf.toString('utf8'));

    const keepWayIds = new Set([...LOOP_WAY_IDS, SPUR_WAY_ID]);
    const keepRelationIds = new Set();

    for (const w of ways.values()) {
      if (w.nds.length < 3) continue;
      const first = nodes.get(w.nds[0]);
      if (!first) continue;
      if (!inExtractBbox(first.lat, first.lon)) continue;

      if (isBuildingTag(w.tags.building) && w.nds[0] === w.nds[w.nds.length - 1]) {
        keepWayIds.add(w.id);
      } else if (
        (w.tags.natural === 'wood' || w.tags.landuse === 'forest') &&
        w.nds[0] === w.nds[w.nds.length - 1]
      ) {
        keepWayIds.add(w.id);
      }
    }

    for (const rel of relations.values()) {
      if (!isBuildingMultipolygon(rel, ways)) continue;
      const outerWays = rel.members
        .filter((mem) => mem.type === 'way' && mem.role === 'outer')
        .map((mem) => ways.get(mem.ref))
        .filter(Boolean);
      const outerRings = assembleMultipolygonRings(outerWays);
      if (outerRings.length === 0) continue;

      const hasNodeInBbox = outerRings.some((ring) =>
        ring.some((nid) => {
          const n = nodes.get(nid);
          return n ? inExtractBbox(n.lat, n.lon) : false;
        })
      );
      if (!hasNodeInBbox) continue;

      keepRelationIds.add(rel.id);
      for (const mem of rel.members) {
        if (mem.type === 'way' && (mem.role === 'outer' || mem.role === 'inner') && ways.has(mem.ref)) {
          keepWayIds.add(mem.ref);
        }
      }
    }

    const keepNodeIds = new Set([
      '1229756480', '21556374', '21276863', '27281814', '1229756045',
      '3034741424', GATE_NODE_ID,
    ]);
    for (const wid of keepWayIds) {
      const w = ways.get(wid);
      if (!w) continue;
      for (const nid of w.nds) keepNodeIds.add(nid);
    }
    for (const n of nodes.values()) {
      if (n.tags.highway === 'bus_stop' || n.tags.railway === 'subway_entrance') {
        const [x, z] = project(n.lat, n.lon);
        if (x > -420 && x < 480 && z > -480 && z < 580) {
          keepNodeIds.add(n.id);
        }
      }
    }

    const extract = {
      nodes: [...keepNodeIds].map((id) => nodes.get(id)).filter(Boolean).sort(numericIdSort),
      ways: [...keepWayIds].map((id) => ways.get(id)).filter(Boolean).sort(numericIdSort),
      relations: [...keepRelationIds].map((id) => relations.get(id)).filter(Boolean).sort(numericIdSort),
    };

    fs.mkdirSync(path.dirname(EXTRACT_PATH), { recursive: true });
    fs.writeFileSync(EXTRACT_PATH, JSON.stringify(extract));

    const sourceMeta = {
      acquisitionUrl: 'https://api.openstreetmap.org/api/0.6/map?bbox=9.091,48.742,9.112,48.754',
      fetchedAtUtc: '2026-12-28T15:26:10Z',
      rawXmlBytes: xmlBuf.length,
      rawXmlSha256: sha256,
      bounds: { west: 9.091, south: 48.742, east: 9.112, north: 48.754 },
      origin: { lat: ORIGIN_LAT, lon: ORIGIN_LON },
      projection: { xPerDegLon: SCALE_X, zPerDegLat: SCALE_Z },
      license: 'ODbL 1.0',
      attribution: '© OpenStreetMap contributors',
      attributionUrl: 'https://www.openstreetmap.org/copyright',
      extractFile: 'data/osm/campus-extract.json',
      buildScript: 'scripts/build-map-data.mjs',
    };
    fs.writeFileSync(SOURCE_PATH, JSON.stringify(sourceMeta, null, 2) + '\n');
    console.log(
      `Saved compact extract (${(fs.statSync(EXTRACT_PATH).size / 1024).toFixed(1)} KB, ${extract.relations.length} building relations) and SOURCE.json`
    );
  }

  const raw = JSON.parse(fs.readFileSync(EXTRACT_PATH, 'utf8'));
  const nodes = new Map(raw.nodes.map((n) => [n.id, n]));
  const ways = new Map(raw.ways.map((w) => [w.id, w]));
  const relations = new Map((raw.relations || []).map((r) => [r.id, r]));
  return { nodes, ways, relations };
}

function assembleLoop(nodes, ways) {
  // Walk the 16 loop ways in order starting at Southwest junction (1229756480)
  let currentNodeId = '1229756480';
  const points = [];
  const nodeIds = [];
  const segments = [];

  for (const wid of LOOP_WAY_IDS) {
    const w = ways.get(wid);
    if (!w) throw new Error(`Missing allowlisted loop way ${wid}`);
    let nds = [...w.nds];
    if (nds[0] === currentNodeId) {
      // forward
    } else if (nds[nds.length - 1] === currentNodeId) {
      nds.reverse();
    } else {
      throw new Error(`Way ${wid} does not connect to node ${currentNodeId}`);
    }
    const startIdx = points.length === 0 ? 0 : points.length - 1;
    for (let i = points.length === 0 ? 0 : 1; i < nds.length; i++) {
      const n = nodes.get(nds[i]);
      if (!n) throw new Error(`Missing node ${nds[i]}`);
      points.push(project(n.lat, n.lon));
      nodeIds.push(nds[i]);
    }
    const endIdx = points.length - 1;
    segments.push({
      wayId: wid,
      name: w.tags.name || 'Campusstraße',
      highway: w.tags.highway || 'unclassified',
      startIdx,
      endIdx,
    });
    currentNodeId = nds[nds.length - 1];
  }

  if (currentNodeId !== '1229756480') {
    throw new Error(`Loop did not close cleanly; ended at ${currentNodeId}`);
  }

  let totalLength = 0;
  for (let i = 1; i < points.length; i++) {
    totalLength += dist2D(points[i - 1], points[i]);
  }
  return { points, nodeIds, segments, totalLength };
}

function assembleSpur(nodes, ways) {
  const w = ways.get(SPUR_WAY_ID);
  if (!w) throw new Error(`Missing Allmandring spur way ${SPUR_WAY_ID}`);
  let nds = [...w.nds];
  if (nds[0] !== '21556374') nds.reverse();
  const points = nds.map((id) => {
    const n = nodes.get(id);
    return project(n.lat, n.lon);
  });
  let totalLength = 0;
  for (let i = 1; i < points.length; i++) {
    totalLength += dist2D(points[i - 1], points[i]);
  }
  const gateNode = nodes.get(GATE_NODE_ID);
  const gatePoint = project(gateNode.lat, gateNode.lon);
  // Apron center ~14 m east of the gate along the spur
  const prevPt = points[points.length - 3];
  const dirX = prevPt[0] - gatePoint[0];
  const dirZ = prevPt[1] - gatePoint[1];
  const dirLen = Math.hypot(dirX, dirZ) || 1;
  const apronCenter = [
    +(gatePoint[0] + (dirX / dirLen) * 14.5).toFixed(2),
    +(gatePoint[1] + (dirZ / dirLen) * 14.5).toFixed(2),
  ];
  return {
    wayId: SPUR_WAY_ID,
    name: w.tags.name || 'Allmandring',
    points,
    nodeIds: nds,
    totalLength,
    gate: {
      nodeId: GATE_NODE_ID,
      position: gatePoint,
      normal: [+(dirX / dirLen).toFixed(4), +(dirZ / dirLen).toFixed(4)],
      barrierTag: gateNode.tags.barrier || 'hampshire_gate',
      accessTag: gateNode.tags.motor_vehicle || 'no',
    },
    turningApron: {
      center: apronCenter,
      radius: 10.5,
    },
  };
}

function computeSpawnOnTransitFrontage(loop) {
  let bestDist = Infinity;
  let bestPt = [0, 0];
  let bestHeading = 0;

  // Target right near the transit frontage stretch (slightly northeast of the eastern bus stop at 111.66, 387.35)
  const target = [150, 362];
  for (let i = 1; i < loop.points.length; i++) {
    const a = loop.points[i - 1];
    const b = loop.points[i];
    const mx = (a[0] + b[0]) * 0.5;
    const mz = (a[1] + b[1]) * 0.5;
    const d = Math.hypot(mx - target[0], mz - target[1]);
    if (d < bestDist) {
      bestDist = d;
      bestPt = [mx, mz];
      // Loop order on Universitätsstraße goes NE -> SW (towards 1229756480)!
      bestHeading = Math.atan2(b[0] - a[0], b[1] - a[1]);
    }
  }
  const fx = Math.sin(bestHeading);
  const fz = Math.cos(bestHeading);
  const rightX = -fz;
  const rightZ = fx;

  // Offset pull-off center 4.6 m to the right of road centerline (road half-width = 3.8 m, pull-off adds 5.5 m bay)
  const spawnX = +(bestPt[0] + rightX * 4.6).toFixed(2);
  const spawnZ = +(bestPt[1] + rightZ * 4.6).toFixed(2);

  return {
    position: [spawnX, spawnZ],
    roadAnchor: [+bestPt[0].toFixed(2), +bestPt[1].toFixed(2)],
    heading: +bestHeading.toFixed(4),
    pullOffLength: 26,
    pullOffWidth: 5.5,
  };
}

function computeBuildingHeight(tags, idDigits, landmarkSpec) {
  if (landmarkSpec && typeof landmarkSpec.height === 'number') {
    return landmarkSpec.height;
  }
  const levels = parseFloat(tags['building:levels'] || '0');
  if (levels > 0) {
    return Math.min(34, Math.max(5.5, +(levels * 3.6).toFixed(1)));
  }
  const numericTail = parseInt(String(idDigits).replace(/\D/g, '').slice(-2) || '0', 10);
  return +(7.5 + (numericTail % 4) * 3.2).toFixed(1);
}

export function extractBuildings({ nodes, ways, relations, loopPoints, spurPoints, spawnPosition, apronCenter }) {
  const buildings = [];
  const multipolygonMemberWayIds = new Set();

  function minRoadDist(pt) {
    return Math.min(
      pointToPolylineDist(pt, loopPoints),
      pointToPolylineDist(pt, spurPoints),
      dist2D(pt, spawnPosition),
      dist2D(pt, apronCenter)
    );
  }

  function makeBuildingEntry({ id, idDigits, tags, nodeIds, landmarkSpec }) {
    const ring = nodeIds
      .map((nid) => {
        const n = nodes.get(nid);
        return n ? project(n.lat, n.lon) : null;
      })
      .filter(Boolean);
    if (ring.length < 3) return null;

    const simp = simplifyRing(ring, 1.8);
    const area = polygonArea(simp);
    if (area < 30) return null;

    const center = polygonCentroid(simp);
    const roadDist = minRoadDist(center);
    if (!landmarkSpec && roadDist > 165) return null;

    // Make sure no vertex encroaches onto the road surface
    let minVertDist = Infinity;
    for (const pt of simp) {
      const d = Math.min(
        pointToPolylineDist(pt, loopPoints),
        pointToPolylineDist(pt, spurPoints)
      );
      if (d < minVertDist) minVertDist = d;
    }
    if (!landmarkSpec && minVertDist < 7.0) return null;

    const height = computeBuildingHeight(tags, idDigits, landmarkSpec);
    let landmarkKey = landmarkSpec?.key || null;
    let displayName = landmarkSpec?.name || tags.name || '';
    let address =
      landmarkSpec?.address ||
      (tags['addr:street'] ? `${tags['addr:street']} ${tags['addr:housenumber'] || ''}`.trim() : '');
    let style = landmarkSpec?.style || (height > 20 ? 'campus_tall' : height > 12 ? 'campus_mid' : 'campus_low');

    if (
      !landmarkKey &&
      tags['addr:street'] === 'Universitätsstraße' &&
      tags['addr:housenumber'] === '38'
    ) {
      landmarkKey = 'informatik';
      displayName = tags.name || 'Fachbereich Informatik';
      address = 'Universitätsstraße 38';
      style = 'informatik';
    }

    return {
      id,
      name: displayName,
      address,
      landmarkKey,
      height,
      style,
      center,
      polygon: simp,
    };
  }

  // 1. Building multipolygon relations (outer rings stitched; all outer/inner member ways deduplicated)
  for (const rel of relations.values()) {
    if (!isBuildingMultipolygon(rel, ways)) continue;

    const outerWays = rel.members
      .filter((mem) => mem.type === 'way' && mem.role === 'outer')
      .map((mem) => ways.get(mem.ref))
      .filter(Boolean);
    const outerRings = assembleMultipolygonRings(outerWays);
    if (outerRings.length === 0) continue;

    for (const mem of rel.members) {
      if (mem.type === 'way' && (mem.role === 'outer' || mem.role === 'inner')) {
        multipolygonMemberWayIds.add(mem.ref);
      }
    }

    const mergedTags = {};
    for (const ow of outerWays) {
      Object.assign(mergedTags, ow.tags || {});
    }
    Object.assign(mergedTags, rel.tags || {});

    const lm = LANDMARK_RELATIONS[rel.id] || null;
    for (let ringIdx = 0; ringIdx < outerRings.length; ringIdx++) {
      const entry = makeBuildingEntry({
        id: outerRings.length === 1 ? `rel:${rel.id}` : `rel:${rel.id}:${ringIdx}`,
        idDigits: rel.id,
        tags: mergedTags,
        nodeIds: outerRings[ringIdx],
        landmarkSpec: ringIdx === 0 ? lm : null,
      });
      if (entry) buildings.push(entry);
    }
  }

  // 2. Standalone closed building ways (skipping any way already represented by a building multipolygon)
  for (const w of ways.values()) {
    if (!isBuildingTag(w.tags?.building)) continue;
    if (multipolygonMemberWayIds.has(w.id)) continue;
    if (w.nds.length < 4 || w.nds[0] !== w.nds[w.nds.length - 1]) continue;

    const entry = makeBuildingEntry({
      id: w.id,
      idDigits: w.id,
      tags: w.tags,
      nodeIds: w.nds.slice(0, -1),
      landmarkSpec: LANDMARK_WAYS[w.id] || null,
    });
    if (entry) buildings.push(entry);
  }

  return { buildings, multipolygonMemberWayIds };
}

export function buildMapDataFromExtract({ nodes, ways, relations = new Map() }) {
  const loop = assembleLoop(nodes, ways);
  const spur = assembleSpur(nodes, ways);
  const spawn = computeSpawnOnTransitFrontage(loop);

  const mainRoadHalfWidth = 3.8; // 7.6 m total two-way road
  const spurRoadHalfWidth = 3.0; // 6.0 m total spur road

  // Key anchors
  const anchors = {
    southwestJunction: { name: 'Southwest Junction', nodeId: '1229756480', position: project(nodes.get('1229756480').lat, nodes.get('1229756480').lon) },
    allmandringJunction: { name: 'Allmandring Junction', nodeId: '21556374', position: project(nodes.get('21556374').lat, nodes.get('21556374').lon) },
    northwestBend: { name: 'Northwest Bend (Pfaffenwald)', nodeId: '21276863', position: project(nodes.get('21276863').lat, nodes.get('21276863').lon) },
    northeastBend: { name: 'Northeast Bend', nodeId: '27281814', position: project(nodes.get('27281814').lat, nodes.get('27281814').lon) },
    easternJunction: { name: 'Eastern Junction', nodeId: '1229756045', position: project(nodes.get('1229756045').lat, nodes.get('1229756045').lon) },
    transitFrontage: { name: 'Universität S-Bahn & Bus', nodeId: '3034741424', position: project(48.74447, 9.10668) },
  };

  const { buildings } = extractBuildings({
    nodes,
    ways,
    relations,
    loopPoints: loop.points,
    spurPoints: spur.points,
    spawnPosition: spawn.position,
    apronCenter: spur.turningApron.center,
  });

  if (!buildings.some((b) => b.landmarkKey === 'informatik')) {
    throw new Error(
      'Missing required Informatik (Universitätsstraße 38, OSM relation 2922269) building in extract; refusing to promote another building.'
    );
  }

  const allRoadPts = [loop.points, spur.points];

  // Woods / Forest polygons
  const woods = [];
  for (const w of ways.values()) {
    if (w.tags.natural !== 'wood' && w.tags.landuse !== 'forest') continue;
    if (w.nds.length < 4 || w.nds[0] !== w.nds[w.nds.length - 1]) continue;
    const ring = w.nds.slice(0, -1).map((id) => {
      const n = nodes.get(id);
      return n ? project(n.lat, n.lon) : null;
    }).filter(Boolean);
    if (ring.length < 3) continue;
    const simp = simplifyRing(ring, 5.0);
    if (polygonArea(simp) < 120) continue;
    woods.push({ id: w.id, polygon: simp });
  }

  // Deterministic procedural tree placement inside woods + Pfaffenwald northern skyline + campus verges
  let seed = 487478;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  const buildingBounds = buildings.map((b) => ({
    polygon: b.polygon,
    bounds: polygonBounds(b.polygon),
  }));

  const trees = [];
  function isClearForTree(x, z, minRoad = 10.5) {
    if (pointToPolylineDist([x, z], loop.points) < minRoad) return false;
    if (pointToPolylineDist([x, z], spur.points) < minRoad) return false;
    if (dist2D([x, z], spawn.position) < 15) return false;
    if (dist2D([x, z], spur.turningApron.center) < 16) return false;
    for (const { polygon, bounds } of buildingBounds) {
      if (x >= bounds[0] && x <= bounds[1] && z >= bounds[2] && z <= bounds[3]) {
        if (pointInPolygon([x, z], polygon)) return false;
      }
    }
    return true;
  }

  // 1. Sample trees inside OSM wood polygons
  for (const wood of woods) {
    const [minX, maxX, minZ, maxZ] = polygonBounds(wood.polygon);
    const step = 16;
    for (let x = Math.max(-460, minX); x <= Math.min(500, maxX); x += step) {
      for (let z = Math.max(-480, minZ); z <= Math.min(590, maxZ); z += step) {
        const tx = +(x + (rand() - 0.5) * 10).toFixed(1);
        const tz = +(z + (rand() - 0.5) * 10).toFixed(1);
        if (pointInPolygon([tx, tz], wood.polygon) && isClearForTree(tx, tz, 10.5)) {
          trees.push([tx, tz, +(0.8 + rand() * 0.7).toFixed(2), rand() > 0.35 ? 1 : 0]);
        }
      }
    }
  }

  // 2. Dense Pfaffenwald northern skyline & roadside greenery along north/west/east edges
  for (let i = 0; i < 360; i++) {
    const tx = +(-380 + rand() * 860).toFixed(1);
    const tz = +(-495 + rand() * 145).toFixed(1);
    if (isClearForTree(tx, tz, 11.5)) {
      trees.push([tx, tz, +(0.95 + rand() * 0.85).toFixed(2), rand() > 0.25 ? 1 : 0]);
    }
  }

  // 3. Roadside campus avenue trees (spaced cleanly along the loop and spur verges)
  for (const pts of allRoadPts) {
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const segLen = dist2D(a, b);
      const dx = (b[0] - a[0]) / (segLen || 1);
      const dz = (b[1] - a[1]) / (segLen || 1);
      const nx = -dz, nz = dx;
      for (let s = 18 - (acc % 18); s < segLen; s += 26) {
        const side = ((i + Math.floor(s)) % 2 === 0) ? 1 : -1;
        const offset = 11.5 + rand() * 3.5;
        const tx = +(a[0] + dx * s + nx * side * offset).toFixed(1);
        const tz = +(a[1] + dz * s + nz * side * offset).toFixed(1);
        if (isClearForTree(tx, tz, 10.2)) {
          trees.push([tx, tz, +(0.75 + rand() * 0.45).toFixed(2), 0]);
        }
      }
      acc += segLen;
    }
  }

  // Bus stops & S-Bahn entrances near transit frontage
  const busStops = [];
  const subwayEntrances = [];
  for (const n of nodes.values()) {
    if (n.tags.highway === 'bus_stop') {
      const p = project(n.lat, n.lon);
      if (pointToPolylineDist(p, loop.points) < 28) {
        busStops.push({ id: n.id, name: n.tags.name || 'Universität', position: p });
      }
    }
    if (n.tags.railway === 'subway_entrance') {
      const p = project(n.lat, n.lon);
      if (pointToPolylineDist(p, loop.points) < 40) {
        subwayEntrances.push({ id: n.id, name: 'S-Bahn Universität', position: p });
      }
    }
  }

  // Street signs with German diacritics & landmark pointers (offset cleanly outside road & pull-off verge)
  const signs = [
    { text: 'Universitätsstraße', subtext: 'S-Bahn · Bus', position: [121, 355], facing: spawn.heading + Math.PI },
    { text: 'Pfaffenwaldring 60', subtext: 'Internationales Zentrum', position: [-136, 434], facing: 2.3 },
    { text: 'Allmandring', subtext: 'Sackgasse / Schranke 180 m', position: [-188, 336], facing: 0.2 },
    { text: 'Pfaffenwaldring 57', subtext: 'NWZ II · Hörsaalzentrum', position: [-168, 260], facing: Math.PI },
    { text: 'Pfaffenwaldring', subtext: 'Pfaffenwald', position: [-112, -356], facing: 1.5 },
    { text: 'Pfaffenwaldring 5c', subtext: 'Haus der Studierenden', position: [336, -304], facing: -0.2 },
    { text: 'Universitätsstraße', subtext: 'Campus Zentrum', position: [388, 86], facing: -2.4 },
  ];

  // Closed off-route branches (visual + physical roadblock barriers)
  const branchClosures = [
    {
      id: 'allmandring_gate',
      label: 'Allmandring — Durchfahrt verboten (motor_vehicle=no)',
      position: spur.gate.position,
      normal: spur.gate.normal,
      width: 9.0,
      kind: 'gate',
    },
    {
      id: 'northeast_east_branch',
      label: 'Campus Boundary — Pfaffenwaldring East',
      position: [anchors.northeastBend.position[0] + 14, anchors.northeastBend.position[1] - 2],
      normal: [-1, 0],
      width: 10.0,
      kind: 'boundary',
    },
    {
      id: 'eastern_highway_approach',
      label: 'Campus Boundary — Highway Approach Closed',
      position: [anchors.easternJunction.position[0] + 15, anchors.easternJunction.position[1] - 4],
      normal: [-0.96, 0.28],
      width: 11.0,
      kind: 'boundary',
    },
    {
      id: 'southwest_south_branch',
      label: 'Campus Boundary — Universitätsstraße South',
      position: [anchors.southwestJunction.position[0] - 13, anchors.southwestJunction.position[1] + 10],
      normal: [0.78, -0.62],
      width: 11.0,
      kind: 'boundary',
    },
  ];

  return {
    meta: {
      version: 1,
      name: 'Universität Stuttgart — Campus Vaihingen',
      origin: { lat: ORIGIN_LAT, lon: ORIGIN_LON },
      loopLengthMeters: +loop.totalLength.toFixed(1),
      spurLengthMeters: +spur.totalLength.toFixed(1),
      mainRoadHalfWidth,
      spurRoadHalfWidth,
      attribution: '© OpenStreetMap contributors',
      attributionUrl: 'https://www.openstreetmap.org/copyright',
      license: 'ODbL 1.0',
    },
    spawn,
    anchors,
    loop: {
      points: loop.points,
      segments: loop.segments,
    },
    spur,
    buildings,
    woods,
    trees,
    busStops,
    subwayEntrances,
    signs,
    branchClosures,
  };
}

export function buildMap() {
  const extract = loadExtract();
  const mapData = buildMapDataFromExtract(extract);

  fs.mkdirSync(path.dirname(OUTPUT_MAP_PATH), { recursive: true });
  const jsonStr = JSON.stringify(mapData);
  fs.writeFileSync(OUTPUT_MAP_PATH, jsonStr);
  const gzBytes = zlib.gzipSync(jsonStr).length;

  console.log(`Built ${OUTPUT_MAP_PATH}`);
  console.log(`  Loop length: ${mapData.meta.loopLengthMeters} m (${mapData.loop.points.length} vertices, ${mapData.loop.segments.length} ways)`);
  console.log(`  Spur length: ${mapData.meta.spurLengthMeters} m (${mapData.spur.points.length} vertices)`);
  console.log(`  Spawn: [${mapData.spawn.position.join(', ')}] heading=${mapData.spawn.heading} rad`);
  console.log(`  Buildings: ${mapData.buildings.length}, Landmarks: ${mapData.buildings.filter((b) => b.landmarkKey).map((b) => b.landmarkKey).join(', ')}`);
  console.log(`  Woods: ${mapData.woods.length}, Trees: ${mapData.trees.length}, Bus stops: ${mapData.busStops.length}, Subway: ${mapData.subwayEntrances.length}`);
  console.log(`  Payload size: ${(jsonStr.length / 1024).toFixed(1)} KB raw, ${(gzBytes / 1024).toFixed(1)} KB gzipped`);
  return mapData;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  buildMap();
}
