import { describe, expect, it } from 'vitest';
import { CAMPUS_ZONES } from '../../src/explore/districts.ts';

// Small list of real team/institute names that must not appear in new east-side popups.
const REAL_NAMES = ['Greenteam', 'Rennteam', 'FKFS', 'ARENA2036', 'HdM', 'HLRS', 'Fraunhofer'];
const NEW_EAST_IDS = new Set(['greenteam', 'fkfs']);

describe('district display names', () => {
  it('keeps real team and institute names out of the new east popups, reporting older hits only', () => {
    const hits: Array<{ id: string; field: string; name: string; text: string }> = [];
    for (const zone of CAMPUS_ZONES) {
      for (const [field, text] of [['title', zone.title], ['subtitle', zone.subtitle]] as const) {
        for (const name of REAL_NAMES) {
          if (text.toLowerCase().includes(name.toLowerCase())) {
            hits.push({ id: zone.id, field, name, text });
          }
        }
      }
    }
    const newHits = hits.filter((hit) => NEW_EAST_IDS.has(hit.id));
    expect(newHits).toEqual([]);
    // Existing zones are intentionally not renamed; this baseline makes any new hit visible.
    expect(hits.map((hit) => `${hit.id}.${hit.field}:${hit.name}`).sort()).toEqual([
      'arena2036.title:ARENA2036',
      'fraunhofer.title:Fraunhofer',
      'hdm.subtitle:HdM',
      'hlrs.title:HLRS',
    ]);
    expect(CAMPUS_ZONES.find((zone) => zone.id === 'greenteam')!.title).toBe('RENNDREAM & GREENDREAM');
    expect(CAMPUS_ZONES.find((zone) => zone.id === 'fkfs')!.title).toBe('FKFZ');
  });
});
