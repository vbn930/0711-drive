// Corrected roofs for two LoD2 buildings next to the station. The official LoD2 data replaces their flat, stepped roofs by one
// large ramp; from the west bus stop that ramp looks like a tent behind the shelter. Heights and steps were measured in the
// LGL surface model DOM1 (1 m grid, laser scan) and the step lines also in the orthophoto DOP20. World coordinates, y = NHN - 450.
//   drop:  surfaces of the original building that are replaced (index in "surfaces"; `count` guards against changed data)
//   parts: solid blocks: outline [x, z] and roof height, a number or the plane [height at x0/z0, x0, z0, rise per m in x, in z]
export const LOD2_FIXES = {
  DEBW_5221000QfQm: { // Pfaffenwaldring 55: terraces in front of the tower; the tower's southern front stands 8 m further back
    chunk: 'c_2030_21596', count: 128, base: -0.53,
    drop: [42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 59, 122, 123, 124, 125, 126, 127],
    parts: [
      { roof: 9.8, ring: [[-318.1, -48.7], [-265.1, -45.1], [-264, -59.6], [-278, -60.5], [-278, -52.8], [-317.6, -55.5]] },
      { roof: 14.05, ring: [[-332, -56.5], [-317.6, -55.5], [-278, -52.8], [-278, -60.5], [-307.3, -62.6], [-331.5, -64.3]] },
      { roof: 17.1, ring: [[-307.3, -62.6], [-278, -60.5], [-264, -59.6], [-263.3, -68.9], [-307.25, -71.9]] },
      { roof: 14.05, ring: [[-307.25, -71.9], [-263.3, -68.9], [-262.8, -75.5], [-307.2, -78.2]] },
      { roof: 20.1, base: 17, ring: [[-286, -61.7], [-280, -61.3], [-280, -66.9], [-286, -67.3]] },
      { roof: 49.4, ring: [[-331.5, -64.3], [-307.3, -62.6], [-307.2, -78.2], [-315.7, -78.8], [-330.4, -79.7]] },
    ],
    walls: [{ from: [-262.8, -75.5], to: [-264, -59.6], low: 14, high: 17.1 }], // the neighbouring block above the lower terrace
  },
  DEBW_5221000Qxpc: { // Pfaffenwaldring 53, lecture halls: one slightly tilted hall roof above three lower flat ones
    chunk: 'c_2031_21596', count: 55, base: 5.07, drop: 'all',
    parts: [
      { roof: [18.3, -247, -150, 0.023, -0.028], ring: [[-248.2, -160.2], [-249.4, -142], [-246.9, -140.3], [-229.3, -128.3], [-219.2, -142.2], [-213.2, -151.2], [-211.9, -153.1], [-215, -155.4], [-234, -169.25], [-239.4, -173.2], [-243.7, -166.9]] },
      { roof: 17.1, ring: [[-234, -169.25], [-215, -155.4], [-217, -161], [-222, -166.8], [-229.9, -170.2]] },
      { roof: 13, ring: [[-239.4, -173.2], [-234, -169.25], [-229.9, -170.2], [-222, -166.8], [-217, -161], [-215, -155.4], [-211.9, -153.1], [-208.1, -158.8], [-211.5, -161.6], [-210.4, -163.9], [-211.2, -165.9], [-213.1, -166.4], [-214.6, -165.5], [-223.7, -170.4], [-228.4, -172.3], [-233.3, -173.8], [-238.2, -175]] },
      { roof: 8.4, ring: [[-246.9, -140.3], [-247.7, -128.4], [-237, -116.1], [-229.3, -128.3]] },
      { roof: 11.5, ring: [[-229.3, -128.3], [-237, -116.1], [-231.9, -110.2], [-214.2, -136.5], [-219.2, -142.2]] },
    ],
    walls: [],
  },
};

/** Returns the buildings of one tile with the corrected roofs. `file` is the tile's buildings.json, `origin` its worldPosition. */
export function fixLod2(file, chunk, origin) {
  const ring = pts => pts.flatMap(([x, y, z]) => [x - origin[0], y, z - origin[2]]);
  return { ...file, buildings: file.buildings.map(b => {
    const fix = LOD2_FIXES[b.id];
    if (!fix || fix.chunk !== chunk) return b;
    if (b.surfaces.length !== fix.count) throw new Error(`${b.id}: LoD2 data changed, check the roof correction`);
    const surfaces = fix.drop === 'all' ? [] : b.surfaces.filter((_, i) => !fix.drop.includes(i));
    const wall = ([x0, z0], [x1, z1], low, h0, h1) => surfaces.push({ kind: 'wall', rings: [ring([[x0, h0, z0], [x1, h1, z1], [x1, low, z1], [x0, low, z0]])] });
    for (const { roof, ring: r, base = fix.base } of fix.parts) {
      let area = 0; r.forEach(([x, z], i) => { const [u, w] = r[(i + 1) % r.length]; area += x * w - u * z; });
      const p = area < 0 ? r : [...r].reverse(); // counter-clockwise seen from above
      const y = ([x, z]) => typeof roof === 'number' ? roof : roof[0] + (x - roof[1]) * roof[3] + (z - roof[2]) * roof[4];
      surfaces.push({ kind: 'roof', rings: [ring(p.map(q => [q[0], y(q), q[1]]))] });
      p.forEach((q, i) => { const s = p[(i + 1) % p.length]; wall(s, q, base, y(s), y(q)); });
    }
    for (const { from, to, low, high } of fix.walls) wall(from, to, low, high, high);
    return { ...b, surfaces };
  }) };
}
