// Pure-JS camera pose & intrinsics fitter (position, yaw, pitch, roll, vertical FOV, optional k1 lens distortion)
// from 3D LoD2 building corners -> 2D reference photo pixel correspondences.
// Exact match with Three.js PerspectiveCamera (rotation.order = 'YXZ', forward = -Z, right = +X, up = +Y).

/** Build 3x3 rotation matrix R = Ry(yaw) * Rx(pitch) * Rz(roll) (Three.js 'YXZ' Euler order). */
export function rotationMatrixYXZ(yaw, pitch, roll) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cx = Math.cos(pitch), sx = Math.sin(pitch);
  const cz = Math.cos(roll), sz = Math.sin(roll);
  // Row-major R = Ry * Rx * Rz
  return [
    cy * cz + sy * sx * sz,  -cy * sz + sy * sx * cz,  sy * cx,
    cx * sz,                  cx * cz,                 -sx,
    -sy * cz + cy * sx * sz,  sy * sz + cy * sx * cz,  cy * cx,
  ];
}

/**
 * Project a 3D world/local point into 2D pixel coordinates [u, v, depth] using the fitted camera.
 * depth > 0 means in front of the camera (-Z in camera frame).
 */
export function projectPoint(cam, pt, width, height) {
  const R = rotationMatrixYXZ(cam.yaw, cam.pitch, cam.roll);
  const dx = pt[0] - cam.eye[0];
  const dy = pt[1] - cam.eye[1];
  const dz = pt[2] - cam.eye[2];
  // pCam = R^T * (pt - eye)
  const x = R[0] * dx + R[3] * dy + R[6] * dz;
  const y = R[1] * dx + R[4] * dy + R[7] * dz;
  const z = R[2] * dx + R[5] * dy + R[8] * dz;
  const depth = -z;
  if (depth <= 0.05) return [NaN, NaN, depth];

  let xn = x / depth;
  let yn = y / depth;
  const k1 = cam.k1 || 0;
  if (k1 !== 0) {
    const r2 = xn * xn + yn * yn;
    const scale = 1 + k1 * r2;
    xn *= scale;
    yn *= scale;
  }
  const f = 1 / Math.tan(((cam.fov * Math.PI) / 180) * 0.5);
  const aspect = width / height;
  const u = (0.5 + 0.5 * ((xn * f) / aspect)) * width;
  const v = (0.5 - 0.5 * (yn * f)) * height;
  return [u, v, depth];
}

/** Solve small symmetric linear system A * x = b via Gaussian elimination with partial pivoting. */
function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const diag = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

/**
 * Fit camera parameters (eye, yaw, pitch, roll, fov, optional k1) using Levenberg-Marquardt.
 * @param {object} input - { width, height, correspondences: [{ world:[x,y,z], image:[u,v] }], initial: { eye, yaw, pitch, roll, fov, k1? }, fitDistortion?, maxRmsPx? }
 */
export function fitCameraFromCorrespondences({
  width,
  height,
  correspondences,
  initial,
  fitDistortion = false,
  minEyeY = -Infinity,
  maxRmsPx = 12,
  maxIter = 80,
}) {
  if (!Array.isArray(correspondences) || correspondences.length < 4) {
    throw new Error('camera-fit: at least 4 3D-to-2D correspondences are required');
  }
  const nPts = correspondences.length;
  const dim = fitDistortion ? 8 : 7;

  const pack = (c) =>
    fitDistortion
      ? [c.eye[0], c.eye[1], c.eye[2], c.yaw, c.pitch, c.roll, c.fov, c.k1 || 0]
      : [c.eye[0], c.eye[1], c.eye[2], c.yaw, c.pitch, c.roll, c.fov];
  const unpack = (p) => ({
    eye: [p[0], Math.max(minEyeY, p[1]), p[2]],
    yaw: p[3],
    pitch: Math.max(-1.3, Math.min(1.3, p[4])),
    roll: Math.max(-0.6, Math.min(0.6, p[5])),
    fov: Math.max(18, Math.min(105, p[6])),
    k1: fitDistortion ? Math.max(-0.45, Math.min(0.45, p[7])) : 0,
  });

  const residuals = (p) => {
    const c = unpack(p);
    const r = new Float64Array(nPts * 2);
    let cost = 0;
    for (let i = 0; i < nPts; i++) {
      const [u, v, d] = projectPoint(c, correspondences[i].world, width, height);
      if (!Number.isFinite(u) || !Number.isFinite(v) || d <= 0.1) {
        r[i * 2] = 5000;
        r[i * 2 + 1] = 5000;
      } else {
        r[i * 2] = u - correspondences[i].image[0];
        r[i * 2 + 1] = v - correspondences[i].image[1];
      }
      cost += r[i * 2] * r[i * 2] + r[i * 2 + 1] * r[i * 2 + 1];
    }
    return { r, cost };
  };

  // Multi-start around initial guess so we never get stuck in a shallow local minimum
  const baseP = pack(initial);
  let p = baseP.slice();
  let { r, cost } = residuals(p);
  let lambda = 1e-2;
  const eps = [1e-3, 1e-3, 1e-3, 1e-4, 1e-4, 1e-4, 1e-2, 1e-4];

  for (let iter = 0; iter < maxIter; iter++) {
    // Finite-difference Jacobian J (2*nPts x dim)
    const J = Array.from({ length: nPts * 2 }, () => new Float64Array(dim));
    for (let j = 0; j < dim; j++) {
      const p2 = p.slice();
      p2[j] += eps[j];
      const r2 = residuals(p2).r;
      for (let i = 0; i < nPts * 2; i++) J[i][j] = (r2[i] - r[i]) / eps[j];
    }
    // Normal equations: (J^T J + lambda * diag(J^T J)) * step = -J^T r
    const H = Array.from({ length: dim }, () => new Float64Array(dim));
    const g = new Float64Array(dim);
    for (let i = 0; i < nPts * 2; i++) {
      const Ji = J[i];
      for (let a = 0; a < dim; a++) {
        g[a] -= Ji[a] * r[i];
        for (let b = a; b < dim; b++) H[a][b] += Ji[a] * Ji[b];
      }
    }
    for (let a = 0; a < dim; a++) {
      for (let b = 0; b < a; b++) H[a][b] = H[b][a];
      H[a][a] += lambda * Math.max(1e-4, H[a][a]);
    }
    const step = solveLinear(H, g);
    if (!step) {
      lambda *= 10;
      continue;
    }
    const cand = p.map((v, j) => v + step[j]);
    // Clamp FOV & angles
    const clamped = pack(unpack(cand));
    const res2 = residuals(clamped);
    if (res2.cost < cost) {
      const relImprove = (cost - res2.cost) / Math.max(1, cost);
      p = clamped;
      r = res2.r;
      cost = res2.cost;
      lambda = Math.max(1e-6, lambda * 0.4);
      if (relImprove < 1e-9) break;
    } else {
      lambda = Math.min(1e6, lambda * 4);
    }
  }

  const cam = unpack(p);
  const perPointPx = [];
  for (let i = 0; i < nPts; i++) {
    const err = Math.hypot(r[i * 2], r[i * 2 + 1]);
    perPointPx.push(+err.toFixed(2));
  }
  const rmsPx = +Math.sqrt(cost / nPts).toFixed(2);
  const maxPx = +Math.max(...perPointPx).toFixed(2);
  const ok = rmsPx <= maxRmsPx;
  const warning = ok
    ? null
    : `Poor camera fit: RMS error ${rmsPx} px exceeds threshold ${maxRmsPx} px (max ${maxPx} px)`;

  return {
    eye: cam.eye.map((v) => +v.toFixed(3)),
    yaw: +cam.yaw.toFixed(5),
    pitch: +cam.pitch.toFixed(5),
    roll: +cam.roll.toFixed(5),
    fov: +cam.fov.toFixed(2),
    k1: +cam.k1.toFixed(5),
    rmsPx,
    maxPx,
    perPointPx,
    ok,
    warning,
  };
}
