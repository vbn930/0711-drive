import { face } from '../../v04-mensa/src/frame.js';

/**
 * Closed strip of four-corner sections ordered east-low, west-low,
 * west-high, east-high. The section matching permits a skewed end in plan.
 */
export function foldedVolume(mesh, frame, sections, paints) {
  function quad(a, b, c, d, paint) {
    face(mesh, frame, paint, [a, b, c]);
    face(mesh, frame, paint, [a, c, d]);
  }

  quad(...sections[0], paints.north);
  quad(...sections.at(-1).slice().reverse(), paints.south);
  const sides = [paints.bottom, paints.west, paints.top, paints.east];
  for (let i = 1; i < sections.length; i++) {
    const from = sections[i - 1], to = sections[i];
    for (let j = 0; j < sides.length; j++) {
      const k = (j + 1) % sides.length;
      quad(from[k], from[j], to[j], to[k], sides[j]);
    }
  }
}

export const solidPaint = (paint) => ({
  north: paint, south: paint, east: paint, west: paint, bottom: paint, top: paint,
});
