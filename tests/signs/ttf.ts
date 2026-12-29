/** Just enough TrueType (cmap format 4, hmtx) to measure the committed sign fonts in Node. */
export function parseTtf(buf: { readUInt16BE(o: number): number; readInt16BE(o: number): number; readUInt32BE(o: number): number; toString(e: 'latin1', a: number, b: number): string }) {
  const tables = new Map<string, number>();
  for (let i = 0; i < buf.readUInt16BE(4); i++) {
    const at = 12 + i * 16;
    tables.set(buf.toString('latin1', at, at + 4), buf.readUInt32BE(at + 8));
  }
  const unitsPerEm = buf.readUInt16BE(tables.get('head')! + 18);
  const metrics = buf.readUInt16BE(tables.get('hhea')! + 34);
  const hmtx = tables.get('hmtx')!;
  const cmap = tables.get('cmap')!;
  const glyphs = new Map<number, number>();
  for (let i = 0; i < buf.readUInt16BE(cmap + 2); i++) {
    const sub = cmap + buf.readUInt32BE(cmap + 4 + i * 8 + 4);
    if (buf.readUInt16BE(sub) !== 4) continue;
    const segments = buf.readUInt16BE(sub + 6) / 2;
    const ends = sub + 14;
    const starts = ends + segments * 2 + 2;
    const deltas = starts + segments * 2;
    const offsets = deltas + segments * 2;
    for (let s = 0; s < segments; s++) {
      const start = buf.readUInt16BE(starts + s * 2);
      const end = buf.readUInt16BE(ends + s * 2);
      const delta = buf.readInt16BE(deltas + s * 2);
      const offset = buf.readUInt16BE(offsets + s * 2);
      for (let code = start; code <= end && code !== 0xffff; code++) {
        let glyph = (code + delta) & 0xffff;
        if (offset) {
          glyph = buf.readUInt16BE(offsets + s * 2 + offset + (code - start) * 2);
          if (glyph) glyph = (glyph + delta) & 0xffff;
        }
        if (glyph) glyphs.set(code, glyph);
      }
    }
  }
  const advance = (glyph: number) => buf.readUInt16BE(hmtx + Math.min(glyph, metrics - 1) * 4);
  return {
    has: (ch: string) => glyphs.has(ch.codePointAt(0)!),
    width: (text: string) => [...text].reduce((sum, ch) => sum + advance(glyphs.get(ch.codePointAt(0)!) ?? 0), 0) / unitsPerEm,
  };
}
