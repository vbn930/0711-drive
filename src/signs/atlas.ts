/** Packs every sign face into one canvas so all signs share a texture and a material. */
import { CAP_HEIGHT, type Face, type Measure } from './layout.ts';

export const FONT_FAMILY = 'SignSans';
/** Pixels of bleed round each face, so mipmaps do not pull in a neighbour. */
const GUTTER = 6;

export interface Region { x: number; y: number; w: number; h: number }

export interface Packing {
  width: number;
  height: number;
  pixelsPerMetre: number;
  regions: Region[];
  /** A plain white patch: posts, edges and backs sample it and take vertex colour. */
  white: Region;
}

/** Shelf packing; lowers the resolution until everything fits. */
export function packFaces(faces: readonly Face[], width: number, height: number, pixelsPerMetre: number): Packing {
  const order = faces.map((_, i) => i).sort((a, b) => faces[b].h - faces[a].h);
  for (let ppm = pixelsPerMetre; ppm > 20; ppm *= 0.94) {
    const regions: Region[] = new Array(faces.length);
    const white = { x: GUTTER, y: GUTTER, w: 8, h: 8 };
    let x = white.w + 2 * GUTTER;
    let y = 0;
    let shelf = white.h + 2 * GUTTER;
    let fits = true;
    for (const i of order) {
      const w = Math.min(width - 2 * GUTTER, Math.ceil(faces[i].w * ppm));
      const h = Math.ceil(faces[i].h * ppm);
      if (x + w + 2 * GUTTER > width) {
        x = 0;
        y += shelf;
        shelf = 0;
      }
      if (y + h + 2 * GUTTER > height) {
        fits = false;
        break;
      }
      regions[i] = { x: x + GUTTER, y: y + GUTTER, w, h };
      x += w + 2 * GUTTER;
      shelf = Math.max(shelf, h + 2 * GUTTER);
    }
    if (fits) return { width, height, pixelsPerMetre: ppm, regions, white };
  }
  throw new Error('Sign faces do not fit the atlas');
}

export function drawFace(ctx: CanvasRenderingContext2D, face: Face, region: Region): void {
  const sx = region.w / face.w;
  const sy = region.h / face.h;
  ctx.fillStyle = face.bg;
  ctx.fillRect(region.x - GUTTER, region.y - GUTTER, region.w + 2 * GUTTER, region.h + 2 * GUTTER);
  ctx.save();
  ctx.beginPath();
  ctx.rect(region.x, region.y, region.w, region.h);
  ctx.clip();
  ctx.translate(region.x, region.y);
  for (const item of face.items) {
    ctx.fillStyle = item.color;
    if (item.kind === 'rect') {
      ctx.fillRect(item.x * sx, item.y * sy, item.w * sx, Math.max(1, item.h * sy));
    } else if (item.kind === 'disc') {
      ctx.beginPath();
      ctx.arc(item.x * sx, item.y * sy, item.r * sx, 0, 2 * Math.PI);
      ctx.fill();
    } else {
      ctx.save();
      ctx.translate(item.x * sx, item.y * sy);
      if (item.rotated) ctx.rotate(-Math.PI / 2);
      ctx.font = `${item.bold ? 'bold ' : ''}${item.size * sx}px ${FONT_FAMILY}`;
      ctx.textAlign = item.align;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(item.text, 0, 0);
      ctx.restore();
    }
  }
  ctx.restore();
}

export function canvasMeasure(ctx: CanvasRenderingContext2D): Measure {
  return (text, bold) => {
    ctx.font = `${bold ? 'bold ' : ''}100px ${FONT_FAMILY}`;
    return ctx.measureText(text).width / 100;
  };
}

export { CAP_HEIGHT };
