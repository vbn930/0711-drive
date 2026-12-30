import { describe, expect, it } from 'vitest';
import campusMapRaw from '../../src/data/campus-map.json';
import extractJsonRaw from '../../data/osm/campus-extract.json';
import sourceMetaRaw from '../../data/osm/SOURCE.json';
import type { BuildingData, CampusMapData, Vec2 } from '../../src/types/map.ts';
import { RoadNetwork } from '../../src/world/roadNetwork.ts';
import { isPoseClear } from '../../src/physics/index.ts';
import { setupFleet } from '../physics/setup.ts';
// @ts-expect-error scripts/build-map-data.mjs is a plain Node ESM build script without .d.ts
import * as mapBuilderRaw from '../../scripts/build-map-data.mjs';

interface OsmNode {
  id: string;
  lat: number;
  lon: number;
  tags: Record<string, string>;
}

interface OsmWay {
  id: string;
  nds: string[];
  tags: Record<string, string>;
}

interface OsmRelation {
  id: string;
  members: { type: string; ref: string; role: string }[];
  tags: Record<string, string>;
}

interface OsmExtract {
  nodes: OsmNode[];
  ways: OsmWay[];
  relations: OsmRelation[];
}

interface MapBuilderApi {
  assembleMultipolygonRings: (memberWays: OsmWay[]) => string[][];
  buildMapDataFromExtract: (input: {
    nodes: Map<string, OsmNode>;
    ways: Map<string, OsmWay>;
    relations?: Map<string, OsmRelation>;
  }) => CampusMapData;
  extractBuildings: (input: {
    nodes: Map<string, OsmNode>;
    ways: Map<string, OsmWay>;
    relations: Map<string, OsmRelation>;
    loopPoints: Vec2[];
    spurPoints: Vec2[];
    spawnPosition: Vec2;
    apronCenter: Vec2;
  }) => { buildings: BuildingData[]; multipolygonMemberWayIds: Set<string> };
  isBuildingMultipolygon: (rel: OsmRelation | undefined, ways: Map<string, OsmWay>) => boolean;
  parseRawOsmXml: (xml: string) => {
    nodes: Map<string, OsmNode>;
    ways: Map<string, OsmWay>;
    relations: Map<string, OsmRelation>;
  };
  project: (lat: number, lon: number) => Vec2;
}

const mapBuilder = mapBuilderRaw as unknown as MapBuilderApi;
const mapData = campusMapRaw as unknown as CampusMapData;
const extractRaw = extractJsonRaw as unknown as OsmExtract;
const sourceMeta = sourceMetaRaw as Record<string, unknown>;

function polygonArea(poly: Vec2[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    area += x1 * z2 - x2 * z1;
  }
  return Math.abs(area) * 0.5;
}

function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    const intersect =
      (zi > p[1]) !== (zj > p[1]) &&
      p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

describe('Campus landmarks and OSM building multipolygons (issue 8)', () => {
  it('places Informatik (Universitätsstraße 38) from OSM relation 2922269 on the north side of Universitätsstraße', () => {
    const informatikMatches = mapData.buildings.filter((b) => b.landmarkKey === 'informatik');
    expect(informatikMatches).toHaveLength(1);

    const info = informatikMatches[0];
    expect(info.id).toBe('rel:2922269');
    expect(info.name).toBe('Fachbereich Informatik');
    expect(info.name.length).toBeLessThanOrEqual(26);
    expect(info.address).toBe('Universitätsstraße 38');
    expect(info.style).toBe('informatik');
    // OSM building:levels=3 -> 3 * 3.6 = 10.8 m
    expect(info.height).toBeCloseTo(10.8, 1);

    // Primary-source OSM relation 2922269 center: 48.7451622 N, 9.1066531 E -> [121.21, 293.31]
    const expectedCenter = mapBuilder.project(48.7451622, 9.1066531);
    const centerError = Math.hypot(
      info.center[0] - expectedCenter[0],
      info.center[1] - expectedCenter[1]
    );
    expect(centerError).toBeLessThan(1.5);

    // Must sit on the north (campus) side of Universitätsstraße transit frontage (lower Z = north)
    const transitZ = mapData.anchors.transitFrontage.position[1];
    expect(info.center[1]).toBeLessThan(transitZ - 50);

    // Footprint matches real relation 2922269 outer way 22741007 (~5411 m²)
    const area = polygonArea(info.polygon);
    expect(area).toBeGreaterThan(5000);
    expect(area).toBeLessThan(5800);
    expect(pointInPolygon(info.center, info.polygon)).toBe(true);
  });

  it('keeps Ammonitenweg 11 (way 75024396) as an unlabeled 1-story residential house', () => {
    const amm = mapData.buildings.find((b) => b.id === '75024396');
    expect(amm).toBeDefined();
    expect(amm!.landmarkKey).toBeNull();
    expect(amm!.name).toBe('');
    expect(amm!.address).toBe('Ammonitenweg 11');
    expect(amm!.style).toBe('campus_low');
    expect(amm!.height).toBe(5.5);
    expect(amm!.name).not.toMatch(/Informatik/i);
    expect(amm!.address).not.toMatch(/Universitätsstraße/i);

    const info = mapData.buildings.find((b) => b.id === 'rel:2922269')!;
    const separation = Math.hypot(
      info.center[0] - amm!.center[0],
      info.center[1] - amm!.center[1]
    );
    expect(separation).toBeGreaterThan(215);
    expect(separation).toBeLessThan(235);
  });

  it('includes all nearby OSM building multipolygons including multi-way ETI, Bibliothek, and IFK', () => {
    const byId = new Map(mapData.buildings.map((b) => [b.id, b]));

    const expectedMultipolygons: { id: string; namePart: string; minArea: number }[] = [
      { id: 'rel:2922269', namePart: 'Informatik', minArea: 5000 },
      { id: 'rel:105184', namePart: 'Elektrotechnik', minArea: 10000 },
      { id: 'rel:1524005', namePart: 'Bibliothek', minArea: 1700 },
      { id: 'rel:9286212', namePart: 'IFK', minArea: 1500 },
      { id: 'rel:302192', namePart: 'Gastdozentenhaus', minArea: 900 },
      { id: 'rel:1217101', namePart: 'Hahn-Schickard', minArea: 1000 },
      { id: 'rel:1342887', namePart: 'Eulenhof', minArea: 750 },
      { id: 'rel:1524006', namePart: 'DLR', minArea: 1000 },
    ];

    for (const spec of expectedMultipolygons) {
      const b = byId.get(spec.id);
      expect(b, `Expected multipolygon building ${spec.id}`).toBeDefined();
      expect(b!.name).toContain(spec.namePart);
      expect(polygonArea(b!.polygon)).toBeGreaterThan(spec.minArea);
    }

    // ETI (rel:105184) stitches two open outer ways (23572457 + 1497178230) and has 6 levels -> 21.6 m
    const eti = byId.get('rel:105184')!;
    expect(eti.height).toBeCloseTo(21.6, 1);
    expect(eti.address).toBe('Pfaffenwaldring 47');
    expect(eti.polygon.length).toBeGreaterThanOrEqual(40);
  });

  it('deduplicates all multipolygon member ways and keeps building IDs unique', () => {
    const buildingIds = mapData.buildings.map((b) => b.id);
    expect(new Set(buildingIds).size).toBe(buildingIds.length);

    const ways = new Map(extractRaw.ways.map((w) => [w.id, w]));
    const memberWayIds = new Set<string>();
    for (const rel of extractRaw.relations) {
      if (!mapBuilder.isBuildingMultipolygon(rel, ways)) continue;
      for (const mem of rel.members) {
        if (mem.type === 'way' && (mem.role === 'outer' || mem.role === 'inner')) {
          memberWayIds.add(mem.ref);
        }
      }
    }

    // Old-style multipolygon rel:1524006 has building=yes on outer way 23838808; way 23838808 must not be duplicated
    expect(memberWayIds.has('23838808')).toBe(true);
    expect(buildingIds).not.toContain('23838808');

    for (const id of buildingIds) {
      expect(memberWayIds.has(id), `Member way ${id} should be deduplicated`).toBe(false);
    }
  });

  it('regenerates campus-map.json deterministically from campus-extract.json', () => {
    const nodes = new Map(extractRaw.nodes.map((n) => [n.id, n]));
    const ways = new Map(extractRaw.ways.map((w) => [w.id, w]));
    const relations = new Map(extractRaw.relations.map((r) => [r.id, r]));

    const rebuilt = mapBuilder.buildMapDataFromExtract({ nodes, ways, relations });
    expect(JSON.stringify(rebuilt)).toBe(JSON.stringify(campusMapRaw));

    // Attribution & source metadata remain intact (SOURCE.json now pins the expanded v0.3 OSM extract;
    // campus-extract.json above still reproduces campus-map.json byte-for-byte).
    expect(sourceMeta.license).toBe('ODbL 1.0');
    expect(sourceMeta.rawXmlSha256).toBe(
      '7B518C1A26DCFA49BACF708DD9D861415CE785B6E476E8C602EB9655689C91B6'
    );
  });

  it('preserves loop, gate, fleet clearances, and keeps all trees outside buildings', () => {
    const roads = new RoadNetwork(mapData);
    expect(roads.getLoopLength()).toBeCloseTo(2502.4, 0);
    expect(roads.getSpurLength()).toBeCloseTo(187.9, 0);
    expect(mapData.spur.gate.nodeId).toBe('13426687399');

    const { fleet, world, roads: live } = setupFleet();
    expect(fleet.parked).toHaveLength(4);
    for (const parked of fleet.parked) {
      expect(live.isOnRoad(parked.x, parked.z)).toBe(true);
      expect(isPoseClear(world, parked, parked.car.halfLength)).toBe(true);
    }

    // Zero trees inside any building polygon (including large multipolygons like ETI and Informatik)
    for (const tree of mapData.trees) {
      for (const b of mapData.buildings) {
        expect(pointInPolygon([tree[0], tree[1]], b.polygon)).toBe(false);
      }
    }
  }, 30_000); // Checks every tree against every building; takes about 1.5 s alone and can exceed 5 s on a busy PC.
});

describe('Multipolygon parser, ring stitching, and deduplication unit behavior', () => {
  it('stitches unordered and reversed open outer segments into closed rings and drops unclosed chains', () => {
    const rings = mapBuilder.assembleMultipolygonRings([
      { id: '1', nds: ['a', 'b', 'c'], tags: {} },
      { id: '2', nds: ['e', 'd', 'c'], tags: {} }, // reversed
      { id: '3', nds: ['e', 'a'], tags: {} },
      { id: '4', nds: ['x', 'y', 'z'], tags: {} }, // unclosed, should be dropped
    ]);
    expect(rings).toHaveLength(1);
    expect(rings[0]).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('parses OSM XML relations and deduplicates both outer and inner building-tagged member ways', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<osm version="0.6">
  <node id="1" lat="48.7478" lon="9.1050"/>
  <node id="2" lat="48.7478" lon="9.1054"/>
  <node id="3" lat="48.7475" lon="9.1054"/>
  <node id="4" lat="48.7475" lon="9.1050"/>
  <node id="5" lat="48.7477" lon="9.1051"/>
  <node id="6" lat="48.7477" lon="9.1053"/>
  <node id="7" lat="48.7476" lon="9.1053"/>
  <node id="8" lat="48.7476" lon="9.1051"/>
  <way id="100">
    <nd ref="1"/><nd ref="2"/><nd ref="3"/>
    <tag k="building" v="yes"/>
  </way>
  <way id="101">
    <nd ref="3"/><nd ref="4"/><nd ref="1"/>
  </way>
  <way id="102">
    <nd ref="5"/><nd ref="6"/><nd ref="7"/><nd ref="8"/><nd ref="5"/>
    <tag k="building" v="yes"/>
  </way>
  <relation id="9001">
    <member type="way" ref="100" role="outer"/>
    <member type="way" ref="101" role="outer"/>
    <member type="way" ref="102" role="inner"/>
    <tag k="type" v="multipolygon"/>
    <tag k="name" v="Test &amp; Demo Building"/>
    <tag k="building:levels" v="4"/>
  </relation>
  <relation id="9002">
    <member type="way" ref="100" role="outer"/>
    <member type="way" ref="101" role="outer"/>
    <tag k="type" v="building"/>
    <tag k="building" v="university"/>
  </relation>
</osm>`;

    const { nodes, ways, relations } = mapBuilder.parseRawOsmXml(xml);
    expect(relations.size).toBe(2);
    expect(relations.get('9001')?.tags.name).toBe('Test & Demo Building');
    expect(mapBuilder.isBuildingMultipolygon(relations.get('9001'), ways)).toBe(true);
    // type=building (3D part relation) must not be emitted as a duplicate multipolygon
    expect(mapBuilder.isBuildingMultipolygon(relations.get('9002'), ways)).toBe(false);

    const { buildings, multipolygonMemberWayIds } = mapBuilder.extractBuildings({
      nodes,
      ways,
      relations,
      loopPoints: [
        [-40, -40],
        [40, -40],
      ],
      spurPoints: [
        [-40, -40],
        [-40, 40],
      ],
      spawnPosition: [-40, -40],
      apronCenter: [-40, 40],
    });

    expect(multipolygonMemberWayIds.has('100')).toBe(true);
    expect(multipolygonMemberWayIds.has('101')).toBe(true);
    expect(multipolygonMemberWayIds.has('102')).toBe(true);
    expect(buildings).toHaveLength(1);
    expect(buildings[0].id).toBe('rel:9001');
    expect(buildings[0].name).toBe('Test & Demo Building');
    expect(buildings[0].height).toBeCloseTo(14.4, 1);
  });
});
