import { BODY_DISC_RADIUS, SLIDE, type Pose2D } from '../contracts/drive.ts';
import type { CollisionWorld, Contact } from '../contracts/world.ts';

export const DEFAULT_HALF_LENGTH = 2.15;
/** Penetration left after two passes that rejects the whole substep (wedged in a corner). */
const RESIDUAL_LIMIT_M = 0.03;

/** Centres of the three body discs, as offsets along the car axis. */
export function discOffsets(halfLength: number): [number, number, number] {
  const end = Math.max(0, halfLength - BODY_DISC_RADIUS);
  return [-end, 0, end];
}

interface Correction {
  dx: number;
  dz: number;
  depth: number;
  contact: Contact;
}

/** Largest correction any disc needs for the move from `from` to `to`. */
function worstContact(world: CollisionWorld, from: Pose2D, to: Pose2D, halfLength: number): Correction | null {
  let worst: Correction | null = null;
  for (const offset of discOffsets(halfLength)) {
    const tx = to.x + Math.sin(to.heading) * offset;
    const tz = to.z + Math.cos(to.heading) * offset;
    const contact = world.resolveCircle(
      from.x + Math.sin(from.heading) * offset,
      from.z + Math.cos(from.heading) * offset,
      tx,
      tz,
      BODY_DISC_RADIUS
    );
    if (!contact) continue;
    const dx = contact.x - tx;
    const dz = contact.z - tz;
    const depth = Math.hypot(dx, dz);
    if (!worst || depth > worst.depth) worst = { dx, dz, depth, contact };
  }
  return worst;
}

export interface BodyMotion extends Pose2D {
  vLong: number;
  vLat: number;
}

/**
 * Resolves one substep of the three-disc body against walls, props, cliffs and
 * the perimeter, correcting `state` in place. The normal velocity is removed and
 * at most SLIDE.impactFriction times as much tangential speed, so a graze slides.
 */
export function resolveBody(
  world: CollisionWorld,
  from: Pose2D,
  state: BodyMotion,
  halfLength: number,
  dt: number
): Contact | null {
  let hit: Contact | null = null;
  for (let pass = 0; pass < 2; pass++) {
    const found = worstContact(world, from, state, halfLength);
    if (!found) break;
    hit = found.contact;
    state.x += found.dx;
    state.z += found.dz;

    const sinH = Math.sin(state.heading);
    const cosH = Math.cos(state.heading);
    let vx = sinH * state.vLong - cosH * state.vLat;
    let vz = cosH * state.vLong + sinH * state.vLat;
    const { normalX: nx, normalZ: nz } = found.contact;
    const vn = vx * nx + vz * nz;
    if (vn < 0) {
      vx -= nx * vn;
      vz -= nz * vn;
      const vt = Math.hypot(vx, vz);
      const keep = vt > 1e-9 ? Math.max(0, vt - SLIDE.impactFriction * -vn) / vt : 0;
      state.vLong = (vx * sinH + vz * cosH) * keep;
      state.vLat = (-vx * cosH + vz * sinH) * keep;
    }
  }
  if (!hit) return null;

  const drag = Math.exp(-SLIDE.contactDrag * dt);
  state.vLong *= drag;
  state.vLat *= drag;

  const residual = worstContact(world, from, state, halfLength);
  if (residual && residual.depth > RESIDUAL_LIMIT_M) {
    state.x = from.x;
    state.z = from.z;
    state.heading = from.heading;
    state.vLong = 0;
    state.vLat = 0;
  }
  return hit;
}
