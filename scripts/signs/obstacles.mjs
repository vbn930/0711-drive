/** Spots a sign must leave free. Values mirror the game sources; the unit tests compare them. */

/** src/explore/fastTravel.ts seeds (x, z). */
export const FAST_TRAVEL_SEEDS = [
  [-185, -45], [-296, -116], [-119, -137], [-447, -245], [-285, -188], [-600.1, -74.3], [9, -260],
  [-454.4, -231.5], [-1088.5, 256.1], [-667, 413], [-896, 542], [-426, -543], [-1445, -835], [-545.6, -858.2],
];

/** src/geo/coords.ts DEFAULT_GAME_TO_WORLD. */
export const gameToWorld = ([x, z]) => [
  1.00259226 * x + 0.00138627 * z - 281.33552157,
  -0.0013903 * x + 0.9996882 * z - 425.84400193,
];

/** The parked fleet of src/fleet/fleet.ts: beside the spawn and three loop vertices. */
export function PARKED_CARS(map) {
  const loop = map.loop.points.map(gameToWorld);
  const beside = (index) => [(loop[index][0] + loop[index + 1][0]) / 2, (loop[index][1] + loop[index + 1][1]) / 2];
  return [gameToWorld(map.spawn.position), beside(18), beside(46), beside(61)];
}
