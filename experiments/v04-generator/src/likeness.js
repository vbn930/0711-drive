// Automatic likeness check from a fitted photo camera:
//   1. Projected generated window positions & sizes vs marked photo window boxes (IoU + center pixel error).
//   2. Exposure-compensated wall colour comparison between photo and rendered model samples.
import { projectPoint } from './camera-fit.js';

function boxIoU(a, b) {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[2], b[2]), y1 = Math.min(a[3], b[3]);
  const iw = Math.max(0, x1 - x0), ih = Math.max(0, y1 - y0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  return inter / Math.max(1e-6, areaA + areaB - inter);
}

// Clip a projected band to the annotated section, preserving its sloping edges.
function clipX(polygon, edge, sign) {
  return polygon.flatMap((point, i) => {
    const prev = polygon[(i + polygon.length - 1) % polygon.length];
    const inside = (point[0] - edge) * sign >= 0;
    const prevInside = (prev[0] - edge) * sign >= 0;
    if (inside === prevInside) return inside ? [point] : [];
    const t = (edge - prev[0]) / (point[0] - prev[0]);
    const intersection = [edge, prev[1] + t * (point[1] - prev[1])];
    return inside ? [intersection, point] : [intersection];
  });
}

const bounds = (points) => [
  Math.min(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y)),
  Math.max(...points.map(([x]) => x)), Math.max(...points.map(([, y]) => y)),
];

/**
 * Compare whole generated openings, including merged groups of panes.
 * A { box, bandSegment: true } mark specifies a visible section of a longer ribbon.
 */
export function evaluateWindowLikeness(built, cam, width, height, markedBoxes = []) {
  const openings = built._debug.windows.flatMap(({ corners, normal, type, face, storey, bay }) => {
    const towardCamera = normal.reduce((sum, n, i) => sum + n * (cam.eye[i] - corners[0][i]), 0);
    if (towardCamera <= 0) return [];
    const polygon = corners.map((corner) => projectPoint(cam, corner, width, height));
    if (polygon.some((p) => p[2] <= 0.05)) return [];
    const box = bounds(polygon);
    if (box[2] <= 0 || box[0] >= width || box[3] <= 0 || box[1] >= height) return [];
    return [{ polygon, type, face, storey, bay }];
  });

  const projectedVisible = openings.length;
  const totalMarked = markedBoxes.length;
  if (!totalMarked) return { totalMarked, projectedVisible, meanIoU: null, matchedRatio: null, meanCenterErrPx: null, ok: true };

  // Match strongest overlaps first so one opening cannot explain two photo marks.
  const candidates = markedBoxes.flatMap((mark, markIndex) => {
    const box = mark.box ?? mark;
    return openings.flatMap((opening, openingIndex) => {
      if (mark.bandSegment && opening.type !== 'band') return [];
      const [left, right] = mark.bandSegment ? [box[0], box[2]] : [0, width];
      const polygon = clipX(clipX(opening.polygon, left, 1), right, -1);
      if (!polygon.length) return [];
      const generated = bounds(polygon);
      generated[1] = Math.max(0, generated[1]);
      generated[3] = Math.min(height, generated[3]);
      const iou = boxIoU(box, generated);
      if (!iou) return [];
      const error = Math.hypot(
        (box[0] + box[2] - generated[0] - generated[2]) / 2,
        (box[1] + box[3] - generated[1] - generated[3]) / 2,
      );
      return [{ markIndex, openingIndex, iou, error, box, generated }];
    });
  });
  const used = new Set();
  const matches = Array(totalMarked).fill(null);
  for (const candidate of candidates.sort((a, b) => b.iou - a.iou || a.error - b.error)) {
    if (matches[candidate.markIndex] || used.has(candidate.openingIndex)) continue;
    used.add(candidate.openingIndex);
    matches[candidate.markIndex] = candidate;
  }
  const found = matches.filter(Boolean);
  const meanIoU = +(found.reduce((sum, match) => sum + match.iou, 0) / totalMarked).toFixed(3);
  const matchedCount = found.filter(({ iou }) => iou >= 0.35).length;
  const matchedRatio = +(matchedCount / totalMarked).toFixed(3);
  const meanCenterErrPx = found.length ? +(found.reduce((sum, match) => sum + match.error, 0) / found.length).toFixed(1) : null;
  return {
    totalMarked, projectedVisible, matchedCount, matchedRatio, meanIoU, meanCenterErrPx,
    perMark: matches.map((match) => match && {
      iou: +match.iou.toFixed(3), centerErrPx: +match.error.toFixed(1),
      face: openings[match.openingIndex].face, storey: openings[match.openingIndex].storey,
      bay: openings[match.openingIndex].bay, renderBox: match.generated.map(Math.round),
    }),
    ok: meanIoU >= 0.4 && matchedRatio >= 0.65,
  };
}
/**
 * Exposure-compensated wall colour likeness from paired RGB samples (each [r,g,b] in 0..255).
 */
export function evaluateWallColourLikeness(photoSamples, renderSamples) {
  if (!photoSamples?.length || !renderSamples?.length) {
    return { ok: true, exposureRatio: 1, rawDeltaRgb: null, exposureAdjustedDeltaRgb: null };
  }
  const mean = (arr) => [0, 1, 2].map((c) => arr.reduce((s, p) => s + p[c], 0) / arr.length);
  const pMean = mean(photoSamples);
  const rMean = mean(renderSamples);
  const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const pLum = lum(pMean), rLum = Math.max(1, lum(rMean));
  const exposureRatio = pLum / rLum;
  const rAdj = rMean.map((v) => Math.min(255, v * exposureRatio));
  const rawDelta = Math.hypot(pMean[0] - rMean[0], pMean[1] - rMean[1], pMean[2] - rMean[2]);
  const adjDelta = Math.hypot(pMean[0] - rAdj[0], pMean[1] - rAdj[1], pMean[2] - rAdj[2]);
  return {
    photoMeanRgb: pMean.map((v) => Math.round(v)),
    renderMeanRgb: rMean.map((v) => Math.round(v)),
    exposureRatio: +exposureRatio.toFixed(3),
    rawDeltaRgb: +rawDelta.toFixed(1),
    exposureAdjustedDeltaRgb: +adjDelta.toFixed(1),
    // Pass when chroma/hue matches within 28 RGB units after exposure compensation and exposure ratio is reasonable
    ok: adjDelta <= 28 && exposureRatio >= 0.65 && exposureRatio <= 1.55,
  };
}
