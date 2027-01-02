// Building card schema validator and unwrapper.
// Plain ESM with no Node or DOM dependencies.
import { WALL_MATERIALS, ROOF_MATERIALS, OBJECT_MATERIALS } from './shared-palette.js';
import { PRESET_NAMES, resolveCard } from './presets.js';

export const STATUSES = ['confirmed', 'estimated', 'not_found'];
export const WINDOW_TYPES = ['band', 'punched', 'full_height', 'none'];
export const SHADING_TYPES = ['none', 'louvres', 'panel_white', 'transom', 'overhang', 'vent_flaps'];
export const DOOR_TYPES = ['glass_double', 'metal_glass', 'solid', 'recessed_glass'];
export const ROOF_TYPES = ['flat', 'gable', 'shed'];
export const ROOF_OBJECT_KINDS = ['penthouse', 'skylight_cover', 'hatch', 'gravel_strip', 'box'];
export const FACES = ['north', 'south', 'east', 'west', 'courtyard', 'default'];

const HEX_RE = /^#[0-9a-f]{6}$/i;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Validate a provenance-wrapped field: { value, status }.
 * Returns the inner value if valid, or pushes clear errors and returns undefined.
 */
function checkField(obj, path, errors, checkValue, { optional = false, allowNullWhenNotFound = false } = {}) {
  if (obj === undefined) {
    if (!optional) errors.push(`${path}: required field is missing`);
    return undefined;
  }
  if (!isPlainObject(obj) || !('status' in obj) || !('value' in obj)) {
    errors.push(`${path}: must be an object with { value, status }`);
    return undefined;
  }
  if (!STATUSES.includes(obj.status)) {
    errors.push(`${path}.status: must be one of ${STATUSES.join(', ')} (got ${JSON.stringify(obj.status)})`);
    return undefined;
  }
  if (obj.value === null) {
    if (obj.status === 'not_found' && allowNullWhenNotFound) return null;
    if (optional) return null;
    if (obj.status === 'not_found') { errors.push(`${path}.value: a concrete fallback is required for generation`); return undefined; }
    errors.push(`${path}.value: cannot be null when status is "${obj.status}"`);
    return undefined;
  }
  if (checkValue) {
    const err = checkValue(obj.value);
    if (err) {
      errors.push(`${path}.value: ${err}`);
      return undefined;
    }
  }
  return obj.value;
}

const isNonEmptyString = (v) => (typeof v === 'string' && v.trim().length > 0 ? null : 'must be a non-empty string');
const isHex = (v) => (typeof v === 'string' && HEX_RE.test(v) ? null : 'must be a #rrggbb hex colour');
const isFiniteNum = (min, max) => (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
    ? null
    : `must be a number in [${min}, ${max}] (got ${JSON.stringify(v)})`;
const isInt = (min, max) => (v) =>
  Number.isInteger(v) && v >= min && v <= max
    ? null
    : `must be an integer in [${min}, ${max}] (got ${JSON.stringify(v)})`;
const isOneOf = (list) => (v) =>
  list.includes(v) ? null : `must be one of ${list.join(', ')} (got ${JSON.stringify(v)})`;
const isBool = (v) => (typeof v === 'boolean' ? null : 'must be a boolean');

function validateWindowOverride(ov, path, errors) {
  const checks = {windowType:isOneOf(WINDOW_TYPES), widthShare:isFiniteNum(0,1), sill:isFiniteNum(0,6), head:isFiniteNum(0,8), divisions:isInt(1,8), frameColour:isHex, shading:isOneOf(SHADING_TYPES)};
  for (const [k,check] of Object.entries(checks)) if (ov[k] !== undefined) { const err = check(ov[k]); if(err) errors.push(`${path}.${k}: ${err}`); }
  if (ov.windowType !== 'none' && typeof ov.sill === 'number' && typeof ov.head === 'number' && ov.head <= ov.sill) errors.push(`${path}: head must be greater than sill`);
}
function validateWindowPattern(pat, path, storeyCount, errors) {
  if (!isPlainObject(pat)) {
    errors.push(`${path}: must be an object`);
    return;
  }
  const winType = checkField(pat.windowType, `${path}.windowType`, errors, isOneOf(WINDOW_TYPES));
  const widthShare = checkField(pat.widthShare, `${path}.widthShare`, errors, isFiniteNum(0, 1));
  const sill = checkField(pat.sill, `${path}.sill`, errors, isFiniteNum(0, 6));
  const head = checkField(pat.head, `${path}.head`, errors, isFiniteNum(0, 8));
  if (typeof sill === 'number' && typeof head === 'number' && winType !== 'none' && head <= sill) {
    errors.push(`${path}: head (${head}) must be greater than sill (${sill})`);
  }
  if (winType !== 'none' && widthShare === 0) {
    errors.push(`${path}.widthShare: must be > 0 when windowType is "${winType}"`);
  }
  checkField(pat.divisions, `${path}.divisions`, errors, isInt(1, 8));
  checkField(pat.frameColour, `${path}.frameColour`, errors, isHex);
  checkField(pat.shading, `${path}.shading`, errors, isOneOf(SHADING_TYPES));
  if (pat.recess !== undefined) {
    checkField(pat.recess, `${path}.recess`, errors, isFiniteNum(0.02, 0.8), { optional: true });
  }
  if (pat.storeyShift !== undefined) {
    checkField(
      pat.storeyShift,
      `${path}.storeyShift`,
      errors,
      (v) => {
        if (!Array.isArray(v) || v.length === 0) return 'must be a non-empty array of numbers in [0, 1)';
        for (let i = 0; i < v.length; i++) {
          if (typeof v[i] !== 'number' || !Number.isFinite(v[i]) || v[i] < 0 || v[i] >= 1) {
            return `storeyShift[${i}] must be in [0, 1)`;
          }
        }
        return null;
      },
      { optional: true },
    );
  }
  if (pat.cornerGlass !== undefined) {
    checkField(pat.cornerGlass, `${path}.cornerGlass`, errors, isBool, { optional: true });
  }
  if (pat.mergeAdjacent !== undefined) {
    checkField(pat.mergeAdjacent, `${path}.mergeAdjacent`, errors, isBool, { optional: true });
  }
  if(pat.farTintScale!==undefined)checkField(pat.farTintScale,`${path}.farTintScale`,errors,v=>Array.isArray(v)&&v.length===3&&v.every(x=>Number.isFinite(x)&&x>=.8&&x<=1.25)?null:'must specify three bounded .8–1.25 tint scales');
  if(pat.plainContinuation!==undefined)checkField(pat.plainContinuation,`${path}.plainContinuation`,errors,isBool);
  if(pat.ribWidth!==undefined)checkField(pat.ribWidth,`${path}.ribWidth`,errors,isFiniteNum(.04,.3));
  if(pat.ribColour!==undefined)checkField(pat.ribColour,`${path}.ribColour`,errors,v=>HEX_RE.test(v)?null:'must be a hex colour');
  if(pat.plinthHeight!==undefined)checkField(pat.plinthHeight,`${path}.plinthHeight`,errors,isFiniteNum(.15,.75));
  if (pat.moduleSequence !== undefined) checkField(pat.moduleSequence, `${path}.moduleSequence`, errors, v =>
    Array.isArray(v) && v.length && v.length <= 20 && v.every(x=>['window','solid','louvre'].includes(x)) ? null : 'must be a nonempty window/solid/louvre sequence (max 20)');
  if (pat.upperWindow !== undefined) checkField(pat.upperWindow, `${path}.upperWindow`, errors, v =>
    isPlainObject(v) && Number.isFinite(v.sill) && Number.isFinite(v.head) && v.sill >= head && v.head > v.sill && v.head <= 8 && (!v.panelColour || HEX_RE.test(v.panelColour)) ? null : 'must be a separated upper opening above main head, with sill/head <= 8m');
  if (pat.sunshadeBox !== undefined) checkField(pat.sunshadeBox, `${path}.sunshadeBox`, errors, v =>
    isPlainObject(v) && Number.isFinite(v.height) && v.height > 0 && v.height <= .4 && Number.isFinite(v.depth) && v.depth > 0 && v.depth <= .6 && HEX_RE.test(v.colour) ? null : 'must specify height <= .4m, depth <= .6m and colour');
  void storeyCount;
}

/**
 * Validate a building card JSON object.
 * Returns { valid: boolean, errors: string[], stats: { confirmed, estimated, not_found } }.
 */
export function validateCard(rawCard, { baseCard = null } = {}) {
  const errors = [];
  if (!isPlainObject(rawCard)) {
    return { valid: false, errors: ['card: root must be a JSON object'], stats: { confirmed: 0, estimated: 0, not_found: 0 } };
  }
  if (rawCard.preset !== undefined && !PRESET_NAMES.includes(rawCard.preset)) {
    errors.push(`preset: unknown preset "${rawCard.preset}" (allowed: ${PRESET_NAMES.join(', ')})`);
    return { valid: false, errors, stats: { confirmed: 0, estimated: 0, not_found: 0 } };
  }
  let card;
  try { card = resolveCard(rawCard, { baseCard }); }
  catch (error) { return { valid: false, errors: [`card resolution: ${error.message}`], stats: { confirmed: 0, estimated: 0, not_found: 0 } }; }
  if (card.schema !== 'building-card/0.1') {
    errors.push(`schema: expected "building-card/0.1" (got ${JSON.stringify(card.schema)})`);
  }
  if (typeof card.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,40}$/.test(card.id)) {
    errors.push(`id: must be lowercase slug [a-z0-9_-] (got ${JSON.stringify(card.id)})`);
  }
  if (card.seed !== undefined && (!Number.isInteger(card.seed) || card.seed < 0)) {
    errors.push('seed: must be a non-negative integer');
  }

  checkField(card.name, 'name', errors, isNonEmptyString);
  if (card.nameKo !== undefined) checkField(card.nameKo, 'nameKo', errors, isNonEmptyString, { optional: true });
  checkField(card.address, 'address', errors, isNonEmptyString);
  checkField(card.lod2Ids, 'lod2Ids', errors, (v) => {
    if (!Array.isArray(v) || v.length === 0) return 'must be a non-empty array of LoD2 ID strings';
    for (let i = 0; i < v.length; i++) {
      if (typeof v[i] !== 'string' || !v[i].trim()) return `lod2Ids[${i}] must be a non-empty string`;
    }
    return null;
  });

  // A photo-derived card must use a pitch, never a visible minimum or a hand-entered total.
  if (card.evidence !== undefined) {
    if (!isPlainObject(card.evidence) || card.evidence.schema !== 'photo-bay-evidence/1' || !isPlainObject(card.evidence.facades)) errors.push('evidence: expected photo-bay-evidence/1 with facades');
    const faces = [card.faces, ...(Array.isArray(card.volumes)?card.volumes:[]).map(v=>v?.faces)].filter(isPlainObject);
    for (const group of faces) for (const [dir, f] of Object.entries(group)) if (f && (f.bays !== undefined || f.bayWidth === undefined)) {
      errors.push(`evidence faces.${dir}: use estimated bayWidth and derive wall-length count; visible minimum is never a total (bays forbidden)`);
    }
  }

  // 3 to 5 features
  if (!Array.isArray(card.features)) {
    errors.push('features: must be an array of 3 to 5 feature entries');
  } else {
    if (card.features.length < 3 || card.features.length > 5) {
      errors.push(`features: must contain between 3 and 5 items (got ${card.features.length})`);
    }
    card.features.forEach((f, i) => checkField(f, `features[${i}]`, errors, isNonEmptyString));
  }

  // Storeys
  let storeyCount = 0;
  if (!isPlainObject(card.storeys)) {
    errors.push('storeys: must be an object');
  } else {
    const c = checkField(card.storeys.count, 'storeys.count', errors, isInt(1, 20));
    storeyCount = c || 0;
    const heights = checkField(card.storeys.heights, 'storeys.heights', errors, (v) => {
      if (!Array.isArray(v) || v.length === 0) return 'must be a non-empty array of storey heights in metres';
      for (let i = 0; i < v.length; i++) {
        if (typeof v[i] !== 'number' || !Number.isFinite(v[i]) || v[i] < 2.0 || v[i] > 8.0) {
          return `heights[${i}] must be in [2.0, 8.0] m (got ${JSON.stringify(v[i])})`;
        }
      }
      return null;
    });
    if (storeyCount && Array.isArray(heights) && heights.length !== storeyCount) {
      errors.push(`storeys.heights: length (${heights.length}) must match storeys.count (${storeyCount})`);
    }
    if (card.storeys.plinthHeight !== undefined) {
      checkField(card.storeys.plinthHeight, 'storeys.plinthHeight', errors, isFiniteNum(0, 3.0), { optional: true });
    }
  }

  // Wall
  if (!isPlainObject(card.wall)) {
    errors.push('wall: must be an object');
  } else {
    checkField(card.wall.material, 'wall.material', errors, isOneOf(WALL_MATERIALS));
    checkField(card.wall.colour, 'wall.colour', errors, isHex);
    if (card.wall.panelJoint !== undefined) {
      checkField(card.wall.panelJoint, 'wall.panelJoint', errors, isFiniteNum(0, 0.08), { optional: true });
    }
    if (card.wall.bandHeight !== undefined) {
      checkField(card.wall.bandHeight, 'wall.bandHeight', errors, isFiniteNum(0, 1.5), { optional: true });
    }
    if (card.wall.bandColour !== undefined) {
      checkField(card.wall.bandColour, 'wall.bandColour', errors, isHex, { optional: true });
    }
    if (card.wall.textureOrientation !== undefined) {
      checkField(card.wall.textureOrientation, 'wall.textureOrientation', errors, isOneOf(['vertical', 'horizontal']), { optional: true });
    }
  }

  // Optional multi-volume body description (Big Shape: overhangs, steps, columns, cuts)
  if (card.volumes !== undefined) {
    if (!Array.isArray(card.volumes) || card.volumes.length === 0) {
      errors.push('volumes: must be a non-empty array when provided');
    } else {
      card.volumes.forEach((vol, idx) => {
        const p = `volumes[${idx}]`;
        if (!isPlainObject(vol)) { errors.push(`${p}: must be an object`); return; }
        if (typeof vol.id !== 'string' || !vol.id.trim()) errors.push(`${p}.id: required non-empty string`);
        if (!STATUSES.includes(vol.status)) errors.push(`${p}.status: invalid status`);
        const out = vol.outline;
        const validPoly = Array.isArray(out) && out.length >= 3 && out.every((pt) => Array.isArray(pt) && pt.length === 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]));
        const validObb = isPlainObject(out) && ['u0', 'v0', 'u1', 'v1'].every((k) => typeof out[k] === 'number' && out[k] >= 0 && out[k] <= 1) && out.u1 > out.u0 && out.v1 > out.v0;
        if (!validPoly && !validObb) errors.push(`${p}.outline: must be polygon [[x,z],...] or OBB { u0, v0, u1, v1 }`);
        if (vol.bottomY !== 'ground' && (typeof vol.bottomY !== 'number' || !Number.isFinite(vol.bottomY))) {
          errors.push(`${p}.bottomY: must be "ground" or a finite number`);
        }
        if (vol.topY !== 'lod2Top' && (typeof vol.topY !== 'number' || !Number.isFinite(vol.topY))) {
          errors.push(`${p}.topY: must be "lod2Top" or a finite number`);
        }
        if (typeof vol.bottomY === 'number' && typeof vol.topY === 'number' && vol.topY <= vol.bottomY) {
          errors.push(`${p}: topY (${vol.topY}) must be greater than bottomY (${vol.bottomY})`);
        }
        if (vol.wall !== undefined && !isPlainObject(vol.wall)) errors.push(`${p}.wall: must be an object`);
        if (isPlainObject(vol.wall) && vol.wall.material !== undefined && !WALL_MATERIALS.includes(vol.wall.material)) {
          errors.push(`${p}.wall.material: unknown shared material "${vol.wall.material}"`);
        }
        if (vol.roof !== undefined && !isPlainObject(vol.roof)) errors.push(`${p}.roof: must be an object`);
        if (isPlainObject(vol.roof) && vol.roof.material !== undefined && !ROOF_MATERIALS.includes(vol.roof.material)) {
          errors.push(`${p}.roof.material: unknown shared material "${vol.roof.material}"`);
        }
        if (vol.storeys !== undefined) {
          const st = vol.storeys;
          if (!isPlainObject(st)) errors.push(`${p}.storeys: must be an object`);
          else {
            if (st.heights !== undefined && (!Array.isArray(st.heights) || st.heights.length < 1 || st.heights.length > 20 || st.heights.some(h => isFiniteNum(2, 8)(h)))) errors.push(`${p}.storeys.heights: must contain 1–20 heights in [2, 8]`);
            if (st.count !== undefined && (isInt(1,20)(st.count) || (Array.isArray(st.heights) && st.heights.length !== st.count))) errors.push(`${p}.storeys.count: must agree with heights`);
          }
        }
        if (vol.faces !== undefined && (!isPlainObject(vol.faces) || Object.entries(vol.faces).some(([k,f]) => !FACES.includes(k) || !isPlainObject(f) || !isPlainObject(f.pattern)))) errors.push(`${p}.faces: must contain complete face objects with a pattern`);
        const checkRaw = (obj, path, checks) => {
          if (!isPlainObject(obj)) return;
          for (const [k, check] of Object.entries(checks)) if (obj[k] !== undefined) {
            const err = check(obj[k]); if (err) errors.push(`${path}.${k}: ${err}`);
          }
        };
        checkRaw(vol.wall, `${p}.wall`, {colour:isHex, bandColour:isHex, plinthColour:isHex, bandHeight:isFiniteNum(0,1.5), panelJoint:isFiniteNum(0,.08), textureOrientation:isOneOf(['vertical','horizontal'])});
        checkRaw(vol.roof, `${p}.roof`, {colour:isHex, edgeColour:isHex, parapetHeight:isFiniteNum(0,2), parapetWidth:isFiniteNum(.1,1.5)});
        if (isPlainObject(vol.faces)) for (const [key, face] of Object.entries(vol.faces)) {
          if (!isPlainObject(face) || !isPlainObject(face.pattern)) continue;
          const fp = `${p}.faces.${key}`;
          if (face.bays === undefined && face.bayWidth === undefined) errors.push(`${fp}: must specify bays or bayWidth`);
          checkRaw(face, fp, {bays:isInt(1,120), bayWidth:isFiniteNum(.8,12)});
          const wrappedPattern = Object.fromEntries(Object.entries(face.pattern).map(([k,value]) => [k,{value,status:'estimated'}]));
          validateWindowPattern(wrappedPattern, `${fp}.pattern`, 0, errors);
        }
        if (vol.columns !== undefined) {
          const validGrid = isPlainObject(vol.columns) && typeof vol.columns.spacing === 'number' && vol.columns.spacing > 0.5 && typeof vol.columns.radius === 'number' && vol.columns.radius > 0.05;
          const validList = Array.isArray(vol.columns) && vol.columns.every((c) => isPlainObject(c) && typeof c.x === 'number' && typeof c.z === 'number' && typeof c.radius === 'number' && c.radius > 0.05);
          if (!validGrid && !validList) errors.push(`${p}.columns: must be { spacing, radius, inset? } or [{ x, z, radius }]`);
        }
        if (vol.cuts !== undefined) {
          if (!Array.isArray(vol.cuts)) errors.push(`${p}.cuts: must be an array`);
          else {
            vol.cuts.forEach((ct, ci) => {
              const cp = `${p}.cuts[${ci}]`;
              if (!isPlainObject(ct)) { errors.push(`${cp}: must be an object`); return; }
              if (!['north', 'south', 'east', 'west'].includes(ct.face)) errors.push(`${cp}.face: must be north/south/east/west`);
              if (typeof ct.position !== 'number' || ct.position <= 0 || ct.position >= 1) errors.push(`${cp}.position: must be in (0, 1)`);
              if (typeof ct.width !== 'number' || ct.width <= 0.5) errors.push(`${cp}.width: must be > 0.5`);
              if (typeof ct.height !== 'number' || ct.height <= 1.5) errors.push(`${cp}.height: must be > 1.5`);
              if (typeof ct.depth !== 'number' || ct.depth <= 0.2) errors.push(`${cp}.depth: must be > 0.2`);
            });
          }
        }
      });
    }
  }

  if (card.wall?.plinthColour !== undefined) checkField(card.wall.plinthColour, 'wall.plinthColour', errors, isHex);
  if (card.wall?.panelGrid !== undefined) checkField(card.wall.panelGrid,'wall.panelGrid',errors,v=>isPlainObject(v) &&
    !isFiniteNum(.3,8)(v.width)&&!isFiniteNum(.3,8)(v.height)&&!isFiniteNum(.005,.15)(v.joint)&&v.joint<Math.min(v.width,v.height)/3 ? null:'must specify bounded width/height and joint smaller than one third of spacing');
  // Faces
  if (!isPlainObject(card.faces) || Object.keys(card.faces).length === 0) {
    errors.push('faces: must be a non-empty object keyed by face direction');
  } else {
    const faceKeys = Object.keys(card.faces);
    const hasAll4 = ['north', 'south', 'east', 'west'].every((k) => k in card.faces);
    if (!hasAll4 && !('default' in card.faces)) {
      errors.push('faces: must define all four cardinal faces (north, south, east, west) or a "default" face');
    }
    for (const key of faceKeys) {
      if (!FACES.includes(key)) {
        errors.push(`faces.${key}: unknown face name (allowed: ${FACES.join(', ')})`);
        continue;
      }
      const f = card.faces[key];
      if (!isPlainObject(f)) {
        errors.push(`faces.${key}: must be an object`);
        continue;
      }
      if (f.bays?.value == null && f.bayWidth?.value == null) {
        errors.push(`faces.${key}: must specify bays or bayWidth`);
      }
      if (f.bays !== undefined) {
        checkField(f.bays, `faces.${key}.bays`, errors, isInt(1, 120), { optional: f.bayWidth !== undefined });
      }
      if (f.bayWidth !== undefined) {
        checkField(f.bayWidth, `faces.${key}.bayWidth`, errors, isFiniteNum(0.8, 12), { optional: f.bays !== undefined });
      }
      validateWindowPattern(f.pattern, `faces.${key}.pattern`, storeyCount, errors);

      if (f.storeyOverrides !== undefined) {
        if (!Array.isArray(f.storeyOverrides)) {
          errors.push(`faces.${key}.storeyOverrides: must be an array`);
        } else {
          f.storeyOverrides.forEach((ov, idx) => {
            const p = `faces.${key}.storeyOverrides[${idx}]`;
            if (!isPlainObject(ov)) { errors.push(`${p}: must be an object`); return; }
            if (!Number.isInteger(ov.storey) || ov.storey < 0 || (storeyCount && ov.storey >= storeyCount)) {
              errors.push(`${p}.storey: must be an integer in [0, ${Math.max(0, storeyCount - 1)}]`);
            }
            if (!STATUSES.includes(ov.status)) errors.push(`${p}.status: invalid status`);
            validateWindowOverride(ov, p, errors);
            if (typeof ov.head === 'number' && ov.head <= 0) errors.push(`${p}.head: must be > 0`);
          });
        }
      }

      if (f.exceptions !== undefined) {
        if (!Array.isArray(f.exceptions)) {
          errors.push(`faces.${key}.exceptions: must be an array`);
        } else {
          f.exceptions.forEach((ex, idx) => {
            const p = `faces.${key}.exceptions[${idx}]`;
            if (!isPlainObject(ex)) { errors.push(`${p}: must be an object`); return; }
            if (!STATUSES.includes(ex.status)) errors.push(`${p}.status: invalid status`);
            validateWindowOverride(ex, p, errors);
            if (!Array.isArray(ex.bays) || ex.bays.length !== 2 || !Number.isInteger(ex.bays[0]) || !Number.isInteger(ex.bays[1]) || ex.bays[0] < 0 || ex.bays[1] < ex.bays[0]) {
              errors.push(`${p}.bays: must be [startBay, endBay] with 0 <= startBay <= endBay`);
            }
            if (ex.storeys !== undefined && (!Array.isArray(ex.storeys) || ex.storeys.some((s) => !Number.isInteger(s) || s < 0))) {
              errors.push(`${p}.storeys: must be an array of non-negative storey indices`);
            }
          });
        }
      }
    }
  }

  // Entrances
  if (!Array.isArray(card.entrances)) {
    errors.push('entrances: must be an array');
  } else {
    card.entrances.forEach((e, i) => {
      const p = `entrances[${i}]`;
      if (!isPlainObject(e)) { errors.push(`${p}: must be an object`); return; }
      checkField(e.face, `${p}.face`, errors, isOneOf(['north', 'south', 'east', 'west']));
      checkField(e.position, `${p}.position`, errors, isFiniteNum(0.05, 0.95));
      checkField(e.width, `${p}.width`, errors, isFiniteNum(1.0, 14.0));
      checkField(e.height, `${p}.height`, errors, isFiniteNum(2.0, 6.0));
      checkField(e.door, `${p}.door`, errors, isOneOf(DOOR_TYPES));
      if (e.recess !== undefined) checkField(e.recess, `${p}.recess`, errors, isFiniteNum(0, 4.0), { optional: true });
      if (e.paintedNumber !== undefined) {
        const n = e.paintedNumber;
        const np = `${p}.paintedNumber`;
        if (!isPlainObject(n)) {
          errors.push(`${np}: must be an object`);
        } else {
          checkField(n.text, `${np}.text`, errors, (v) =>
            typeof v === 'string' && /^[A-Z0-9]{1,8}$/.test(v) ? null : 'must contain 1–8 ASCII digits or capital letters');
          checkField(n.colour, `${np}.colour`, errors, isHex);
          checkField(n.side, `${np}.side`, errors, isOneOf(['left', 'right']));
          checkField(n.heightAboveGround, `${np}.heightAboveGround`, errors, isFiniteNum(0.1, 6));
          checkField(n.letterHeight, `${np}.letterHeight`, errors, isFiniteNum(0.1, 1.5));
          if (n.jambGap !== undefined) checkField(n.jambGap, `${np}.jambGap`, errors, isFiniteNum(0.02, 2));
        }
      }
      if (e.canopy !== undefined) {
        checkField(e.canopy, `${p}.canopy`, errors, (v) => {
          if (!isPlainObject(v)) return 'must be null or { depth, thickness }';
          if (typeof v.depth !== 'number' || v.depth <= 0 || v.depth > 6) return 'canopy.depth must be in (0, 6]';
          if (typeof v.thickness !== 'number' || v.thickness <= 0 || v.thickness > 1) return 'canopy.thickness must be in (0, 1]';
          if (v.material !== undefined && !['glass_roof','concrete_precast','window_frame'].includes(v.material)) return 'unsupported canopy material';
          return null;
        }, { optional: true });
      }
      if (e.steps !== undefined) checkField(e.steps, `${p}.steps`, errors, v => isPlainObject(v) &&
        Number.isFinite(v.depth) && v.depth > 0 && v.depth <= 6 && Number.isFinite(v.width) && v.width > 0 && v.width <= 8 &&
        Number.isInteger(v.count) && v.count>0 && v.count<=24 ? null:'must specify step depth <= 6m, width <= 8m and count 1–24');
      if (e.bottomY !== undefined) checkField(e.bottomY, `${p}.bottomY`, errors, isFiniteNum(-100,100));
      if (e.ramp !== undefined) {
        checkField(e.ramp, `${p}.ramp`, errors, (v) => {
          if (!isPlainObject(v)) return 'must be null or { length, width }';
          if (typeof v.length !== 'number' || v.length <= 0 || v.length > 15) return 'ramp.length must be in (0, 15]';
          if (typeof v.width !== 'number' || v.width <= 0 || v.width > 8) return 'ramp.width must be in (0, 8]';
          return null;
        }, { optional: true });
      }
      if (e.objects !== undefined) {
        if (!Array.isArray(e.objects)) {
          errors.push(`${p}.objects: must be an array`);
        } else {
          e.objects.forEach((o, oi) => {
            const op = `${p}.objects[${oi}]`;
            if (!isPlainObject(o)) { errors.push(`${op}: must be an object`); return; }
            if (!STATUSES.includes(o.status)) errors.push(`${op}.status: invalid status`);
            if (!['bollard', 'stele', 'box'].includes(o.kind)) errors.push(`${op}.kind: must be bollard, stele, or box`);
            if (typeof o.offsetU !== 'number' || !Number.isFinite(o.offsetU)) errors.push(`${op}.offsetU: must be a finite number`);
            if (typeof o.offsetOut !== 'number' || o.offsetOut <= 0 || o.offsetOut > 10) errors.push(`${op}.offsetOut: must be in (0, 10]`);
            if (typeof o.height !== 'number' || o.height <= 0.1 || o.height > 6) errors.push(`${op}.height: must be in (0.1, 6]`);
            if (o.material !== undefined && !OBJECT_MATERIALS.includes(o.material)) errors.push(`${op}.material: unknown shared material`);
            if (o.colour !== undefined && !HEX_RE.test(o.colour)) errors.push(`${op}.colour: must be #rrggbb`);
          });
        }
      }
    });
  }

  // Balconies
  if (card.balconies !== undefined) {
    if (!Array.isArray(card.balconies)) {
      errors.push('balconies: must be an array');
    } else {
      card.balconies.forEach((b, i) => {
        const p = `balconies[${i}]`;
        if (!isPlainObject(b)) { errors.push(`${p}: must be an object`); return; }
        checkField(b.face, `${p}.face`, errors, isOneOf(['north', 'south', 'east', 'west']));
        checkField(b.position, `${p}.position`, errors, isFiniteNum(0.05, 0.95));
        checkField(b.width, `${p}.width`, errors, isFiniteNum(1.0, 20.0));
        checkField(b.depth, `${p}.depth`, errors, isFiniteNum(0.4, 3.5));
        checkField(b.storeys, `${p}.storeys`, errors, (v) =>
          Array.isArray(v) && v.length > 0 && v.every((s) => Number.isInteger(s) && s >= 0) ? null : 'must be non-empty array of storey indices',
        );
        if (b.railingColour !== undefined) checkField(b.railingColour, `${p}.railingColour`, errors, isHex, { optional: true });
      });
    }
  }

  // Outside stairs
  if (card.outsideStairs !== undefined) {
    if (!Array.isArray(card.outsideStairs)) {
      errors.push('outsideStairs: must be an array');
    } else {
      card.outsideStairs.forEach((s, i) => {
        const p = `outsideStairs[${i}]`;
        if (!isPlainObject(s)) { errors.push(`${p}: must be an object`); return; }
        checkField(s.face, `${p}.face`, errors, isOneOf(['north', 'south', 'east', 'west']));
        checkField(s.position, `${p}.position`, errors, isFiniteNum(0.05, 0.95));
        checkField(s.width, `${p}.width`, errors, isFiniteNum(0.8, 5.0));
        checkField(s.depth, `${p}.depth`, errors, isFiniteNum(0.8, 6.0));
        checkField(s.topStorey, `${p}.topStorey`, errors, isInt(1, 10));
      });
    }
  }

  // Roof
  if (!isPlainObject(card.roof)) {
    errors.push('roof: must be an object');
  } else {
    checkField(card.roof.type, 'roof.type', errors, isOneOf(ROOF_TYPES));
    checkField(card.roof.material, 'roof.material', errors, isOneOf(ROOF_MATERIALS));
    checkField(card.roof.colour, 'roof.colour', errors, isHex);
    if (card.roof.coverHoles !== undefined) {
      checkField(card.roof.coverHoles, 'roof.coverHoles', errors, isBool, { optional: true });
    }
    if (!isPlainObject(card.roof.edge)) {
      errors.push('roof.edge: must be an object');
    } else {
      checkField(card.roof.edge.parapetHeight, 'roof.edge.parapetHeight', errors, isFiniteNum(0, 2.0));
      checkField(card.roof.edge.parapetWidth, 'roof.edge.parapetWidth', errors, isFiniteNum(0.1, 1.5));
      checkField(card.roof.edge.colour, 'roof.edge.colour', errors, isHex);
    }
    if (card.roof.objects !== undefined) {
      if (!Array.isArray(card.roof.objects)) {
        errors.push('roof.objects: must be an array');
      } else {
        card.roof.objects.forEach((o, i) => {
          const p = `roof.objects[${i}]`;
          if (!isPlainObject(o)) { errors.push(`${p}: must be an object`); return; }
          if (!STATUSES.includes(o.status)) errors.push(`${p}.status: invalid status`);
          if (!ROOF_OBJECT_KINDS.includes(o.kind)) errors.push(`${p}.kind: must be one of ${ROOF_OBJECT_KINDS.join(', ')}`);
          for (const k of ['u0', 'v0', 'u1', 'v1']) {
            if (typeof o[k] !== 'number' || o[k] < 0 || o[k] > 1) errors.push(`${p}.${k}: must be in [0, 1]`);
          }
          if (o.u1 <= o.u0 || o.v1 <= o.v0) errors.push(`${p}: u1 > u0 and v1 > v0 required`);
          if (typeof o.height !== 'number' || o.height <= 0 || o.height > 10) errors.push(`${p}.height: must be in (0, 10]`);
          if (!OBJECT_MATERIALS.includes(o.material)) errors.push(`${p}.material: unknown shared material "${o.material}"`);
          if (o.colour !== undefined && !HEX_RE.test(o.colour)) errors.push(`${p}.colour: must be #rrggbb`);
        });
      }
    }
  }

  // Cross-field geometric checks: reject windows crossing floor bands, leaving walls, or overlapping doors!
  const heightsArr = Array.isArray(card.storeys?.heights?.value) ? card.storeys.heights.value : null;
  const bandHVal = typeof card.wall?.bandHeight?.value === 'number' ? card.wall.bandHeight.value : 0.3;
  if (heightsArr && heightsArr.length > 0 && isPlainObject(card.faces)) {
    const maxStoreyH = Math.max(...heightsArr);
    const minStoreyH = Math.min(...heightsArr);
    const nonTopMaxH = heightsArr.length > 1 ? Math.max(...heightsArr.slice(0, -1)) : maxStoreyH;
    for (const [fKey, fSpec] of Object.entries(card.faces)) {
      if (!isPlainObject(fSpec) || !isPlainObject(fSpec.pattern)) continue;
      const pat = fSpec.pattern;
      const wt = pat.windowType?.value;
      const sill = pat.sill?.value;
      const head = pat.head?.value;
      if (wt && wt !== 'none' && typeof head === 'number' && typeof sill === 'number') {
        if (wt === 'punched' || wt === 'band') {
          const allowedMaxHead = +(nonTopMaxH - bandHVal + 0.05).toFixed(2);
          if (head > allowedMaxHead) {
            errors.push(`faces.${fKey}.pattern.head: window head (${head} m) crosses floor band (max allowed ${allowedMaxHead} m for storey height ${nonTopMaxH} m and bandHeight ${bandHVal} m)`);
          }
        } else if (head > maxStoreyH + 0.05) {
          errors.push(`faces.${fKey}.pattern.head: window head (${head} m) exceeds storey height (${maxStoreyH} m)`);
        }
        if (sill >= minStoreyH - bandHVal) {
          errors.push(`faces.${fKey}.pattern.sill: sill (${sill} m) leaves the storey below the floor band (max < ${(minStoreyH - bandHVal).toFixed(2)} m)`);
        }
      }
      // Check entrance bounds & explicit exception overlap with entrances on the same face
      const faceBays = fSpec.bays?.value;
      const faceBayW = fSpec.bayWidth?.value;
      if (Array.isArray(card.entrances)) {
        card.entrances.forEach((ent, ei) => {
          if (ent?.face?.value !== fKey) return;
          const pos = ent.position?.value;
          const wid = ent.width?.value;
          if (typeof faceBays === 'number' && typeof faceBayW === 'number' && typeof pos === 'number' && typeof wid === 'number') {
            const wallLen = faceBays * faceBayW;
            const halfFrac = (wid * 0.5) / wallLen;
            if (pos - halfFrac < 0 || pos + halfFrac > 1) {
              errors.push(`entrances[${ei}]: entrance (position ${pos}, width ${wid} m) leaves the ${fKey} wall (length ${wallLen.toFixed(1)} m)`);
            }
            // Reject an explicit exception that forces a window inside an entrance's bay span on storey 0
            if (Array.isArray(fSpec.exceptions)) {
              const entBay0 = Math.floor((pos - halfFrac) * faceBays);
              const entBay1 = Math.floor((pos + halfFrac) * faceBays);
              fSpec.exceptions.forEach((ex, xi) => {
                if (Array.isArray(ex?.bays) && ex.bays.length === 2 && ex.windowType && ex.windowType !== 'none' && (ex.storeys === undefined || (Array.isArray(ex.storeys) && ex.storeys.includes(0)))) {
                  if (ex.bays[0] <= entBay1 && ex.bays[1] >= entBay0 && ex.bays[0] >= entBay0 && ex.bays[1] <= entBay1) {
                    errors.push(`faces.${fKey}.exceptions[${xi}]: window exception bays [${ex.bays[0]}, ${ex.bays[1]}] directly overlaps entrances[${ei}] on storey 0`);
                  }
                }
              });
            }
          }
        });
      }
    }
  }

  // Count provenance stats
  const stats = { confirmed: 0, estimated: 0, not_found: 0 };
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!isPlainObject(node)) return;
    if ('status' in node && STATUSES.includes(node.status)) {
      stats[node.status]++;
      if ('value' in node && Object.keys(node).length === 2) return;
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(card);

  return { valid: errors.length === 0, errors, stats };
}

/**
 * Unwrap all { value, status } wrappers into a plain object for the generator.
 */
export function unwrapCard(node) {
  if (Array.isArray(node)) return node.map(unwrapCard);
  if (!isPlainObject(node)) return node;
  if ('value' in node && STATUSES.includes(node.status)) {
    return unwrapCard(node.value);
  }
  const out = {};
  for (const [k, v] of Object.entries(node)) out[k] = unwrapCard(v);
  return out;
}

export function assertValidCard(card, opts = {}) {
  const res = validateCard(card, opts);
  if (!res.valid) {
    throw new Error(`Invalid building card (${card?.id ?? 'unknown'}):\n  - ${res.errors.join('\n  - ')}`);
  }
  return res;
}
