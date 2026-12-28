import type { RoadPolyline } from '../contracts/app.ts';
import type { CampusMapData } from '../types/map.ts';

/** Named road polylines for corridor zones. Pass the world-frame map (toWorldMap). */
export function roadPolylinesFromMap(map: CampusMapData): RoadPolyline[] {
  const roads: RoadPolyline[] = map.loop.segments.map((s) => ({
    points: map.loop.points.slice(s.startIdx, s.endIdx + 1),
    halfWidth: map.meta.mainRoadHalfWidth,
    closed: false,
    name: s.name,
  }));
  // The loop's last segment may end one past the final point, wrapping to the start.
  map.loop.segments.forEach((s, i) => {
    if (s.endIdx >= map.loop.points.length) roads[i].points.push(map.loop.points[0]);
  });
  roads.push({
    points: map.spur.points,
    halfWidth: map.meta.spurRoadHalfWidth,
    closed: false,
    name: map.spur.name,
  });
  return roads;
}
