/**
 * One template per sign type. Pure: turns a sign record into flat faces (in
 * metres, origin top left) plus the posts that carry them. Text is measured
 * through `measure`, so the same layout runs in the browser and in tests.
 */
import type { SignLine, SignPanelData, SignRecord, SignType } from './types.ts';

/** Advance width of `text` at an em size of one. */
export type Measure = (text: string, bold: boolean) => number;

export interface RectItem { kind: 'rect'; x: number; y: number; w: number; h: number; color: string }
export interface DiscItem { kind: 'disc'; x: number; y: number; r: number; color: string }
export interface TextItem {
  kind: 'text';
  text: string;
  /** Left end of the run, or its middle when centred; y is the baseline. */
  x: number;
  y: number;
  /** Em height in metres. */
  size: number;
  /** Measured width in metres. */
  width: number;
  bold: boolean;
  color: string;
  align: 'left' | 'center' | 'right';
  /** Reads bottom to top, turned about (x, y). */
  rotated?: boolean;
}
export type Item = RectItem | DiscItem | TextItem;

export interface Face { w: number; h: number; bg: string; items: Item[] }

export interface Panel {
  face: Face;
  /** Offset of the panel centre along the sign's right axis. */
  offset: number;
  /** Bottom edge above the ground. */
  bottom: number;
  /** Extra turn relative to the sign's yaw (crossed street plates). */
  yaw: number;
  /** Street names repeat on the back; arrows would point the wrong way. */
  twoSided: boolean;
}

export interface Post { offset: number; depth: number; top: number; radius: number; lean?: number }

export interface SignLayout { panels: Panel[]; posts: Post[]; postColor: string; backColor: string }

export const CAP_HEIGHT = 0.729;
/** House-number letters are this share of the digit height. */
export const SUFFIX_SCALE = 0.4;

const WHITE = '#FFFFFF';
const NAVY = '#1D2D44';
const GREEN = '#006B3F';
const RED = '#C82333';
const YELLOW = '#FFCC00';
const BLACK = '#1D1D1B';
const ORANGE = '#FF8A00';
const DEFAULT_POSTS = '#8C9298';

interface Spec {
  size: number;
  bold: boolean;
  color?: string;
  /** Filled bar behind the line. */
  bar?: string;
  align?: 'left' | 'center' | 'right';
}

/** Lays text runs inside `[x, x + maxW]`, shrinking to fit. Returns the item. */
function run(measure: Measure, text: string, x: number, maxW: number, baseline: number, size: number, bold: boolean, color: string, align: 'left' | 'center' | 'right' = 'left'): TextItem {
  const natural = measure(text, bold);
  const fitted = natural * size > maxW ? maxW / natural : size;
  return { kind: 'text', text, x: align === 'center' ? x + maxW / 2 : align === 'right' ? x + maxW : x, y: baseline, size: fitted, width: natural * fitted, bold, color, align };
}

/**
 * Stacks styled lines top to bottom. Blank lines keep their place. If the lines
 * do not fit the face, all sizes shrink together.
 */
function flow(measure: Measure, face: Face, lines: SignLine[], specs: (line: SignLine) => Spec, color: string, pad: number, top = pad, center = false): void {
  const gap = 1.32;
  const need = lines.reduce((sum, line) => sum + specs(line).size * gap, 0);
  const room = face.h - top - pad;
  const scale = need > room ? room / need : 1;
  const inner = face.w - 2 * pad;
  // Institute codes and their names form two aligned columns.
  const columns = lines.filter((l) => /\S {2}\S/.test(l.text ?? '') && /body/.test(l.style));
  const codeWidth = Math.max(0, ...columns.map((l) => measure(l.text!.split('  ')[0], specs(l).bold) * specs(l).size * scale));
  let y = top + (center && need < room ? (room - need) / 2 : 0);
  for (const line of lines) {
    const spec = specs(line);
    const size = spec.size * scale;
    const advance = size * gap;
    if (spec.bar) face.items.push({ kind: 'rect', x: pad * 0.4, y: y + advance * 0.04, w: face.w - pad * 0.8, h: advance * 0.94, color: spec.bar });
    if (line.text) {
      const baseline = y + advance / 2 + size * CAP_HEIGHT / 2;
      const ink = spec.color ?? (spec.bar ? WHITE : color);
      const parts = line.text.split('  ');
      if (parts.length === 2 && columns.includes(line)) {
        face.items.push(run(measure, parts[0], pad, codeWidth || inner, baseline, size, spec.bold, ink));
        face.items.push(run(measure, parts[1], pad + codeWidth + size * 0.5, inner - codeWidth - size * 0.5, baseline, size, spec.bold, ink));
      } else if (parts.length === 2 && /^[\w\-–]{1,6}$/.test(parts[1])) {
        // A destination with its building number set flush right.
        const numberWidth = measure(parts[1], spec.bold) * size;
        face.items.push(run(measure, parts[0], pad, inner - numberWidth - size * 0.6, baseline, size, spec.bold, ink));
        face.items.push(run(measure, parts[1], face.w - pad - numberWidth, numberWidth + 1e-6, baseline, size, spec.bold, ink));
      } else {
        face.items.push(run(measure, line.text, pad, inner, baseline, size, spec.bold, ink, spec.align ?? (center ? 'center' : 'left')));
      }
    }
    y += advance;
  }
}

const NAVY_STYLES: Record<string, Spec> = {
  header_regular: { size: 0.068, bold: false },
  address_regular: { size: 0.062, bold: false },
  title_bold: { size: 0.082, bold: true },
  label_small: { size: 0.04, bold: false },
  body: { size: 0.048, bold: false },
  body_bold: { size: 0.056, bold: true },
  body_small: { size: 0.044, bold: false },
  footer_small: { size: 0.042, bold: false },
  section_red: { size: 0.056, bold: true, bar: RED },
};

const face = (w: number, h: number, bg: string): Face => ({ w, h, bg, items: [] });

function pairPosts(width: number, top: number): Post[] {
  const at = Math.max(0.12, width / 2 - 0.12);
  return [-at, at].map((offset) => ({ offset, depth: -0.05, top, radius: 0.035 }));
}

function navyBoard(sign: SignRecord, measure: Measure): Omit<SignLayout, 'postColor' | 'backColor'> {
  const bg = sign.colours.background ?? '#003366';
  const gap = sign.panels.length > 1 ? 0.08 : 0;
  const w = (sign.width - gap * (sign.panels.length - 1)) / sign.panels.length;
  const bottom = sign.totalHeight - sign.height;
  const panels: Panel[] = [];
  const posts: Post[] = [];
  sign.panels.forEach((data, i) => {
    const f = face(w, sign.height, bg);
    const lines = data.lines.slice();
    // A rule separates the university and address block from the institutes.
    const head = lines.map((l) => /^(header|address)_regular$/.test(l.style)).lastIndexOf(true);
    let top = 0.06;
    if (head >= 0) {
      const block = lines.splice(0, head + 1);
      const height = block.reduce((s, l) => s + NAVY_STYLES[l.style].size * 1.32, 0);
      flow(measure, { ...f, h: top + height + 0.06 }, block, (l) => NAVY_STYLES[l.style] ?? NAVY_STYLES.body, WHITE, 0.06, top);
      top += height + 0.02;
      f.items.push({ kind: 'rect', x: 0.06, y: top, w: w - 0.12, h: 0.008, color: WHITE });
      top += 0.04;
    }
    flow(measure, f, lines, (l) => NAVY_STYLES[l.style] ?? NAVY_STYLES.body, WHITE, 0.06, top);
    const offset = -sign.width / 2 + w / 2 + i * (w + gap);
    panels.push({ face: f, offset, bottom, yaw: 0, twoSided: false });
    for (const post of pairPosts(w, sign.totalHeight - 0.05)) posts.push({ ...post, offset: post.offset + offset });
  });
  return { panels, posts };
}

/** Digits set large with their letter suffix at 40 % of the digit height. */
export function splitHouseNumber(token: string): { main: string; suffix: string; tail: string } | null {
  const m = /^(\d+)( ?[A-Za-z](?:,[A-Za-z])*)?(-| ?[←→↑↓])?$/.exec(token);
  if (!m) return null;
  return { main: m[1], suffix: (m[2] ?? '').trim(), tail: m[3] ?? '' };
}

function numberPanel(sign: SignRecord, measure: Measure): Omit<SignLayout, 'postColor' | 'backColor'> {
  const w = sign.width;
  const h = sign.height;
  const f = face(w, h, sign.colours.background ?? '#F2F3F4');
  const ink = sign.colours.text ?? NAVY;
  const lines = sign.panels.flatMap((p) => p.lines);
  const street = lines.find((l) => l.style === 'vertical_street_left');
  const pad = 0.05;
  const stripe = 0.24;
  if (street?.text) {
    const room = h - 2 * pad;
    const size = Math.min(0.14, room / measure(street.text, true));
    const length = measure(street.text, true) * size;
    f.items.push({ kind: 'text', text: street.text, x: pad + size * CAP_HEIGHT + 0.02, y: h - pad - (room - length) / 2, size, width: length, bold: true, color: ink, align: 'left', rotated: true });
  }
  f.items.push({ kind: 'rect', x: stripe, y: pad, w: 0.012, h: h - 2 * pad, color: ink });

  const rows = lines.filter((l) => l !== street);
  const weight = (l: SignLine) => (/number|arrow/.test(l.style) ? 1 : 0.42);
  const total = rows.reduce((s, l) => s + weight(l), 0) || 1;
  const unitH = Math.min(0.42, (h - 2 * pad) / total);
  const x = stripe + 0.06;
  const maxW = w - x - pad;
  let y = pad + ((h - 2 * pad) - unitH * total) / 2;
  const fullEm = (unitH * 0.78) / CAP_HEIGHT;
  const widthAt = (n: NonNullable<ReturnType<typeof splitHouseNumber>>, size: number) =>
    measure(n.main + n.tail, true) * size + (n.suffix ? (measure(n.suffix, true) * SUFFIX_SCALE + 0.04) * size : 0);
  // Every house number on a panel is set at one size: that of the widest.
  const digits = Math.min(fullEm, ...rows.flatMap((row) => {
    const n = row.text ? splitHouseNumber(row.text) : null;
    return n ? [(fullEm * maxW) / widthAt(n, fullEm)] : [];
  }));
  for (const row of rows) {
    const rowH = unitH * weight(row);
    const em = (rowH * 0.78) / CAP_HEIGHT;
    const baseline = y + rowH * 0.89;
    if (row.text && row.style === 'badge_small') {
      f.items.push({ kind: 'rect', x, y: y + rowH * 0.1, w: maxW, h: rowH * 0.85, color: ink });
      f.items.push(run(measure, row.text, x, maxW, baseline, em, true, WHITE, 'center'));
    } else if (row.text) {
      const number = splitHouseNumber(row.text);
      if (number) {
        const size = digits;
        const main = run(measure, number.main, x, maxW, baseline, size, true, ink);
        f.items.push(main);
        let next = x + main.width;
        if (number.suffix) {
          next += size * 0.04;
          const suffix = run(measure, number.suffix, next, maxW, baseline, size * SUFFIX_SCALE, true, ink);
          f.items.push(suffix);
          next += suffix.width;
        }
        if (number.tail) f.items.push(run(measure, number.tail, next, maxW, baseline, size, true, ink));
      } else {
        f.items.push(run(measure, row.text, x, maxW, baseline, em, true, ink));
      }
    }
    y += rowH;
  }
  const bottom = sign.totalHeight - sign.height;
  // Two legs with the crossed brace of the campus panels.
  const legs = pairPosts(w, bottom + 0.1);
  const span = legs[1].offset - legs[0].offset;
  const lean = Math.atan2(span, bottom);
  const brace = [1, -1].map((dir) => ({ offset: 0, depth: -0.05, top: Math.hypot(span, bottom), radius: 0.018, lean: lean * dir }));
  return { panels: [{ face: f, offset: 0, bottom, yaw: 0, twoSided: false }], posts: [...legs, ...brace] };
}

const GUIDE_STYLES: Record<string, Spec> = {
  arrow_header: { size: 0.085, bold: true },
  section_header: { size: 0.07, bold: true },
  section_header_right: { size: 0.07, bold: false, align: 'right' },
  body: { size: 0.062, bold: false },
  body_bold: { size: 0.075, bold: true },
  body_small: { size: 0.055, bold: false },
  emergency: { size: 0.05, bold: true, bar: GREEN },
};

/** Blades stacked from the top of the post, each as tall as its lines. */
function guidePost(sign: SignRecord, measure: Measure): Omit<SignLayout, 'postColor' | 'backColor'> {
  const spec = (l: SignLine) => GUIDE_STYLES[l.style] ?? GUIDE_STYLES.body;
  const ink = sign.colours.text ?? NAVY;
  const w = Math.min(sign.width, 1.1);
  const pad = 0.035;
  const gap = 0.05;
  const heights = sign.panels.map((p) => p.lines.reduce((s, l) => s + spec(l).size * 1.32, 0) + 2 * pad);
  const lowest = 0.7;
  const needed = heights.reduce((s, x) => s + x, 0) + gap * (heights.length - 1);
  const top = Math.max(sign.totalHeight, Math.min(3.1, lowest + needed));
  const scale = Math.min(1, (top - lowest) / needed);
  let y = top;
  const panels = sign.panels.map((data: SignPanelData, i) => {
    const h = heights[i] * scale;
    const f = face(w, h, sign.colours.background ?? '#F2F3F4');
    flow(measure, f, data.lines, spec, ink, pad);
    f.items.push({ kind: 'rect', x: 0, y: 0, w, h: 0.012, color: ink });
    f.items.push({ kind: 'rect', x: 0, y: h - 0.012, w, h: 0.012, color: ink });
    y -= h;
    const panel: Panel = { face: f, offset: sign.panelShiftM ?? 0, bottom: y, yaw: 0, twoSided: false };
    y -= gap;
    return panel;
  });
  return { panels, posts: sign.omitPost ? [] : [{ offset: 0, depth: -0.07, top, radius: 0.045 }] };
}

function streetPlate(sign: SignRecord, measure: Measure): Omit<SignLayout, 'postColor' | 'backColor'> {
  const lines = sign.panels.flatMap((p) => p.lines);
  const bg = sign.colours.background ?? '#1B263B';
  const ink = sign.colours.text ?? WHITE;
  const w = sign.width;
  const arrow = lines.some((l) => l.style === 'white_arrow_street' || l.style === 'direction_small');
  const panels: Panel[] = [];
  let top = sign.totalHeight;
  if (arrow) {
    const h = Math.max(0.24, sign.height + (lines.length - 1) * 0.1);
    const f = face(w, h, bg);
    border(f, ink);
    flow(measure, f, lines, (l) => (l.style === 'direction_small' ? { size: 0.07, bold: false } : { size: 0.12, bold: true }), ink, 0.035, 0.035, true);
    panels.push({ face: f, offset: 0, bottom: top - h, yaw: 0, twoSided: false });
  } else {
    let street = 0;
    for (const line of lines) {
      const sub = line.style === 'housenumber_subplate';
      const h = sub ? 0.13 : 0.19;
      const width = sub ? 0.34 : w;
      const f = face(width, h, bg);
      border(f, ink, 0.008);
      if (line.text) f.items.push(run(measure, line.text, 0.03, width - 0.06, h / 2 + (sub ? 0.075 : 0.11) * CAP_HEIGHT / 2, sub ? 0.075 : 0.11, true, ink, 'center'));
      // Crossing plates turn along their own street; the sign yaw is the first one.
      const turn = sign.plates && !sub ? (sign.plates[Math.min(street, sign.plates.length - 1)].yaw - sign.plates[0].yaw) : 0;
      if (!sub) street++;
      top -= h;
      panels.push({ face: f, offset: 0, bottom: top, yaw: turn, twoSided: true });
    }
  }
  // The pole stops under the lowest name plate, so it never pokes through the lettering.
  return { panels, posts: [{ offset: 0, depth: arrow ? -0.06 : 0, top: arrow ? sign.totalHeight - 0.02 : top + 0.02, radius: 0.035 }] };
}

function border(f: Face, color: string, t = 0.015): void {
  f.items.push(
    { kind: 'rect', x: t, y: t, w: f.w - 2 * t, h: t, color },
    { kind: 'rect', x: t, y: f.h - 2 * t, w: f.w - 2 * t, h: t, color },
    { kind: 'rect', x: t, y: t, w: t, h: f.h - 2 * t, color },
    { kind: 'rect', x: f.w - 2 * t, y: t, w: t, h: f.h - 2 * t, color },
  );
}

function directionBoard(sign: SignRecord, measure: Measure): Omit<SignLayout, 'postColor' | 'backColor'> {
  const w = sign.width;
  const spec = (l: SignLine): Spec => {
    if (l.style === 'yellow_inset') return { size: 0.11, bold: true, bar: YELLOW, color: BLACK };
    if (l.style === 'road_direction_header') return { size: 0.085, bold: false };
    if (l.style === 'white_arrow_street') return { size: 0.13, bold: true, align: 'center' };
    return { size: 0.115, bold: true };
  };
  const heights = sign.panels.map((p) => p.lines.reduce((s, l) => s + spec(l).size * 1.32, 0) + 0.1);
  const gap = 0.05;
  const needed = heights.reduce((s, x) => s + x, 0) + gap * (heights.length - 1);
  const single = sign.panels.length === 1;
  const top = sign.totalHeight;
  const room = single ? sign.height : Math.min(sign.height + 0.3, top - 0.9);
  const scale = Math.min(1, room / needed);
  let y = top;
  const panels = sign.panels.map((data, i) => {
    const h = single ? sign.height : heights[i] * scale;
    const f = face(w, h, sign.colours.background ?? WHITE);
    flow(measure, f, data.lines, spec, sign.colours.text ?? BLACK, 0.05, 0.05, data.lines.length === 1);
    border(f, sign.colours.text ?? BLACK);
    y -= h;
    const panel: Panel = { face: f, offset: 0, bottom: y, yaw: 0, twoSided: false };
    y -= gap;
    return panel;
  });
  return { panels, posts: pairPosts(w, top - 0.05) };
}

function busSign(sign: SignRecord, measure: Measure): Omit<SignLayout, 'postColor' | 'backColor'> {
  const lines = sign.panels.flatMap((p) => p.lines);
  const bg = sign.colours.background ?? '#F2F3F4';
  const ink = sign.colours.text ?? NAVY;
  const w = Math.max(0.6, sign.width);
  const disc = 0.46;
  const top = sign.totalHeight;
  const icon = face(disc, disc, bg);
  const green = sign.colours.symbol_fg ?? '#007A3D';
  const r = disc / 2;
  icon.items.push(
    { kind: 'disc', x: r, y: r, r: r * 0.98, color: green },
    { kind: 'disc', x: r, y: r, r: r * 0.84, color: sign.colours.symbol_bg ?? '#FFD500' },
  );
  const h = lines.find((l) => l.style === 'bus_stop_icon');
  if (h?.text) icon.items.push(run(measure, h.text, 0, disc, r + 0.29 * CAP_HEIGHT / 2, 0.29, true, green, 'center'));
  const rows = lines.filter((l) => l !== h);
  const spec = (l: SignLine): Spec => {
    if (l.style === 'bus_stop_name') return { size: 0.09, bold: true };
    if (l.style === 'bus_zone_orange') return { size: 0.06, bold: true, bar: ORANGE, color: BLACK };
    return { size: 0.065, bold: false };
  };
  const plateH = rows.reduce((s, l) => s + spec(l).size * 1.32, 0) + 0.08;
  const plate = face(w, plateH, bg);
  flow(measure, plate, rows, spec, ink, 0.04);
  return {
    panels: [
      { face: icon, offset: 0, bottom: top - disc, yaw: 0, twoSided: true },
      { face: plate, offset: 0, bottom: top - disc - 0.03 - plateH, yaw: 0, twoSided: true },
    ],
    posts: [{ offset: 0, depth: -0.05, top: top - disc / 2, radius: 0.035 }],
  };
}

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** The recorded ink, or black/white if a driver could not read it on this ground. */
export function readableInk(ink: string, bg: string): string {
  const [a, b] = [luminance(ink), luminance(bg)].sort((x, y) => y - x);
  if ((a + 0.05) / (b + 0.05) >= 3) return ink;
  return luminance(bg) > 0.3 ? BLACK : WHITE;
}

const BOARD_EM: Record<string, number> = {
  facade_xl: 2, facade_bold: 1, number_xl: 0.4, header_regular: 0.2, title_bold: 0.24,
  logo_bold: 0.34, logo_bars: 0.3, body_bold: 0.14, body_small: 0.1, vertical_label: 0.1,
};

/** Boards, totems and wall lettering: centred lines, as large as they fit. */
function campusBoard(sign: SignRecord, measure: Measure): Omit<SignLayout, 'postColor' | 'backColor'> {
  const w = sign.width;
  const h = sign.height;
  const bg = sign.colours.background ?? WHITE;
  const f = face(w, h, bg);
  const ink = readableInk(sign.colours.text ?? NAVY, bg);
  const lines = sign.panels.flatMap((p) => p.lines).filter((l) => l.style !== 'icon');
  const pad = Math.min(w, h) * 0.07;
  const vertical = lines.filter((l) => l.style === 'vertical_label');
  const rows = lines.filter((l) => l.style !== 'vertical_label');
  const labelH = vertical.length ? h * 0.3 : 0;
  // A blank wall word keeps a small place so the confirmed lettering stays large.
  const spec = (l: SignLine): Spec => ({ size: !l.text && /facade/.test(l.style) ? 0.3 : BOARD_EM[l.style] ?? 0.1, bold: !/body_small|header_regular/.test(l.style), align: 'center' });
  const before = vertical.length ? rows.slice(0, 2) : rows;
  const after = vertical.length ? rows.slice(2) : [];
  const upper = vertical.length ? h * 0.3 : h;
  flow(measure, { ...f, h: upper }, before, spec, ink, pad, pad, true);
  if (vertical.length) {
    const column = (w - 2 * pad) / vertical.length;
    vertical.forEach((line, i) => {
      if (!line.text) return;
      const size = Math.min(0.14, (labelH - pad) / measure(line.text, true), column * 0.7);
      const width = measure(line.text, true) * size;
      f.items.push({ kind: 'text', text: line.text, x: pad + column * (i + 0.5) + size * CAP_HEIGHT / 2, y: upper + labelH - (labelH - width) / 2, size, width, bold: true, color: ink, align: 'left', rotated: true });
    });
    flow(measure, f, after, spec, ink, pad, upper + labelH, true);
  }
  if (sign.colours.accent && sign.mount === 'posts') f.items.push({ kind: 'rect', x: 0, y: 0, w, h: Math.min(0.06, h * 0.05), color: sign.colours.accent });
  const bottom = sign.mount === 'posts' ? Math.max(0, sign.height >= sign.totalHeight ? 0 : Math.min(sign.totalHeight - h, 1.4)) : sign.elevation ?? 3;
  const posts = sign.mount === 'posts' && bottom > 0 ? pairPosts(w, bottom + h - 0.05) : [];
  return { panels: [{ face: f, offset: 0, bottom, yaw: 0, twoSided: false }], posts };
}

const TEMPLATES: Record<SignType, (sign: SignRecord, measure: Measure) => Omit<SignLayout, 'postColor' | 'backColor'>> = {
  navy_building_board: navyBoard,
  white_number_panel: numberPanel,
  white_guide_post: guidePost,
  street_name_plate: streetPlate,
  campus_direction_arrow: directionBoard,
  bus_sbahn_sign: busSign,
  dorm_campus_board: campusBoard,
};

export function layoutSign(sign: SignRecord, measure: Measure): SignLayout {
  const template = TEMPLATES[sign.type];
  if (!template) throw new Error(`No sign template for ${sign.type}`);
  const layout = template(sign, measure);
  return {
    ...layout,
    postColor: sign.colours.posts ?? sign.colours.structure ?? DEFAULT_POSTS,
    backColor: sign.type === 'street_name_plate' ? sign.colours.background ?? NAVY : '#9AA0A6',
  };
}
