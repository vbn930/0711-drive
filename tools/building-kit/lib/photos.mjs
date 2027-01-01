// Puts the model next to a reference photo from the same camera: photo, model, half and half.
// The photos are read from a folder outside Git, and the result is only written outside Git.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fitCameraFromCorrespondences, projectPoint } from './camera-fit.js';
import { insideGit } from './config.mjs';
import { turn } from './views.js';

/** The limits of the generator's comparison. They hold for every building. */
export const FIT = { rmsPx: 12, maxPx: 20, clearance: [0.8, 3] };

export function rectifyFit(pf) {
  const solve = (options) => fitCameraFromCorrespondences({ ...pf, initial: pf, ...options });
  if (!pf.fitDistortion) {
    return { fit: solve({}), correspondences: pf.correspondences, wallSamples: pf.wallSamples, windowBoxes: pf.windowBoxes };
  }

  const lensFit = solve({ maxIter: 600 });
  const cx = pf.width / 2, cy = pf.height / 2;
  const focal = cy / Math.tan(lensFit.fov * Math.PI / 360);
  const lens = { k1: lensFit.k1, focal, scale: 0.75 };
  const transform = ([u, v]) => {
    const radius = Math.hypot(u - cx, v - cy) / focal;
    let r = radius;
    for (let i = 0; i < 30; i++) r = radius / (1 + lens.k1 * r * r);
    const scale = radius ? lens.scale * r / radius : lens.scale;
    if (!Number.isFinite(scale) || 1 + 3 * lens.k1 * r * r <= 0 ||
        Math.abs(r * (1 + lens.k1 * r * r) - radius) > 1e-5) {
      throw new Error('Photo annotation lies outside the invertible lens region');
    }
    return [cx + (u - cx) * scale, cy + (v - cy) * scale];
  };
  const correspondences = pf.correspondences.map((point) => ({ ...point, image: transform(point.image) }));
  const windowBoxes = pf.windowBoxes?.map((mark) => {
    const [x0, y0, x1, y1] = mark.box ?? mark;
    const corners = [[x0, y0], [x0, y1], [x1, y0], [x1, y1]].map(transform);
    const box = [Math.min(...corners.map(([x]) => x)), Math.min(...corners.map(([, y]) => y)),
      Math.max(...corners.map(([x]) => x)), Math.max(...corners.map(([, y]) => y))];
    return mark.box ? { ...mark, box } : box;
  });
  const fit = solve({
    correspondences, fitDistortion: false,
    initial: { ...lensFit, fov: 360 / Math.PI * Math.atan(cy / (focal * lens.scale)) },
  });
  return { fit, lens, correspondences, windowBoxes, wallSamples: pf.wallSamples?.map(transform) };
}

export function measureFittedFrame(frame, fit, correspondences, width, height) {
  if (frame.width !== width || frame.height !== height) throw new Error('Fitted framebuffer and photo dimensions differ');
  if (frame.pixels.length !== correspondences.length || frame.pixels.some((p) => !p)) {
    throw new Error(`Fitted framebuffer is missing calibration marks: ${JSON.stringify(frame.pixels)}`);
  }
  const perPointPx = correspondences.map(({ world, image }, i) => {
    const [u, v] = frame.pixels[i];
    const [su, sv] = projectPoint(fit, world, width, height);
    if (!(Math.hypot(u - su, v - sv) <= 1)) {
      throw new Error(`Camera and framebuffer disagree at calibration mark ${i + 1}`);
    }
    return Math.hypot(u - image[0], v - image[1]);
  });
  const rmsPx = Math.sqrt(perPointPx.reduce((sum, error) => sum + error ** 2, 0) / perPointPx.length);
  const maxPx = Math.max(...perPointPx);
  if (Math.abs(rmsPx - fit.rmsPx) > 1 || Math.abs(maxPx - fit.maxPx) > 1) {
    throw new Error('Solver and framebuffer reprojection errors disagree');
  }
  return { rmsPx: +rmsPx.toFixed(2), maxPx: +maxPx.toFixed(2), perPointPx: perPointPx.map((value) => +value.toFixed(2)) };
}
export async function buildFittedComparison(page, photoPath, frame, outPath, calibration, measured, attribution) {
  const photoB64 = fs.readFileSync(photoPath).toString('base64');
  const ext = path.extname(photoPath).toLowerCase() === '.png' ? 'png' : 'jpeg';
  const res = await page.evaluate(async ({ photoSrc, frame, calibration, measured, attribution }) => {
    const loadImg = async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image;
    };
    const [photo, render] = await Promise.all([loadImg(photoSrc), loadImg(`data:image/png;base64,${frame.image}`)]);
    const W = frame.width, H = frame.height;
    if ([photo, render].some((image) => image.naturalWidth !== W || image.naturalHeight !== H)) {
      throw new Error('Reference photo and fitted render must have the marked dimensions');
    }
    const canvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
    const pc = canvas(W, H);
    const pctx = pc.getContext('2d', { willReadFrequently: true });
    pctx.drawImage(photo, 0, 0);
    const { lens, fit, wallSamples = [], correspondences } = calibration;
    if (lens) {
      const source = pctx.getImageData(0, 0, W, H).data;
      const rectified = pctx.createImageData(W, H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const dx = (x + 0.5 - W / 2) / lens.scale, dy = (y + 0.5 - H / 2) / lens.scale;
          const kr2 = lens.k1 * (dx ** 2 + dy ** 2) / lens.focal ** 2;
          const sx = Math.floor(W / 2 + dx * (1 + kr2));
          const sy = Math.floor(H / 2 + dy * (1 + kr2));
          const offset = (y * W + x) * 4;
          if (1 + 3 * kr2 > 0 && sx >= 0 && sx < W && sy >= 0 && sy < H) {
            const start = (sy * W + sx) * 4;
            rectified.data.set(source.subarray(start, start + 4), offset);
          } else {
            rectified.data.set([20, 24, 30, 255], offset);
          }
        }
      }
      pctx.putImageData(rectified, 0, 0);
    }
    const rc = canvas(W, H);
    const rctx = rc.getContext('2d', { willReadFrequently: true });
    rctx.drawImage(render, 0, 0);
    const sample = (ctx, [u, v]) => {
      const data = ctx.getImageData(Math.round(u) - 2, Math.round(v) - 2, 5, 5).data;
      return [0, 1, 2].map((c) => data.reduce((sum, value, i) => i % 4 === c ? sum + value : sum, 0) / 25);
    };
    const photoRgb = wallSamples.map((point) => sample(pctx, point));
    const renderRgb = wallSamples.map((point) => sample(rctx, point));

    // Keep source pixels one-to-one. Titles and attribution sit outside the images.
    const out = canvas(W * 3, H + 62);
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#14181e';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(pc, 0, 34);
    ctx.drawImage(rc, W, 34);
    ctx.drawImage(pc, W * 2, 34);
    ctx.globalAlpha = 0.5;
    ctx.drawImage(rc, W * 2, 34);
    ctx.globalAlpha = 1;

    const cross = ([x, y], panel, index, color, labelY) => {
      x += W * panel;
      y += 34;
      ctx.save();
      ctx.beginPath();
      ctx.rect(W * panel, 34, W, H);
      ctx.clip();
      ctx.beginPath();
      ctx.moveTo(x - 6, y); ctx.lineTo(x + 6, y);
      ctx.moveTo(x, y - 6); ctx.lineTo(x, y + 6);
      ctx.strokeStyle = '#101419';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.strokeStyle = '#101419';
      ctx.strokeText(index + 1, x + 8, y + labelY);
      ctx.fillStyle = color;
      ctx.fillText(index + 1, x + 8, y + labelY);
      ctx.restore();
    };

    for (const [i, point] of correspondences.entries()) {
      cross(point.image, 0, i, '#ffcb54', 12);
      cross(frame.pixels[i], 1, i, '#56f3ff', 12);
      cross(point.image, 2, i, '#ffcb54', 12);
      cross(frame.pixels[i], 2, i, '#56f3ff', -8);
    }

    ctx.fillStyle = '#f2f5f8';
    ctx.font = 'bold 16px system-ui, sans-serif';
    ctx.fillText(lens ? 'Rectified Reference Photo' : 'Reference Photo', 12, 23);
    ctx.fillText(measured ? `Model · Solver / framebuffer RMS ${fit.rmsPx} / ${measured.rmsPx} px` : 'Model · camera set by eye, error not measured', W + 12, 23);
    ctx.fillText('50% Blend · Gold photo marks / cyan rendered marks', W * 2 + 12, 23);
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillText(attribution, W + 12, H + 53);
    return { b64: out.toDataURL('image/jpeg', 0.93).split(',')[1], photoRgb, renderRgb };
  }, { photoSrc: `data:image/${ext};base64,${photoB64}`, frame, calibration, measured, attribution });
  fs.writeFileSync(outPath, Buffer.from(res.b64, 'base64'));
  return res;
}

/** Best of several starts, so that a rough start camera is enough. Everything is in world axes, relative to the building position. */
export function solveCamera(photo, axesDeg) {
  const { width, height, start, pointsWidth = width } = photo, at = (p) => turn(p, axesDeg);
  const correspondences = photo.points.map(([, world, px]) => ({ world: at(world), image: px.map((v) => (v * width) / pointsWidth) }));
  let fit = null;
  for (const dx of [0, -5, 5, -10, 10]) for (const dz of [0, -8, 8]) for (const fov of start.fov ? [start.fov, start.fov * 0.6, Math.min(100, start.fov * 1.5)] : [20, 45, 70]) {
    const eye = at([start.eye[0] + dx, start.eye[1], start.eye[2] + dz]), [x, y, z] = at(start.look).map((v, i) => eye[i] - v);
    const next = fitCameraFromCorrespondences({ width, height, correspondences, initial: { eye, yaw: Math.atan2(x, z), pitch: -Math.atan2(y, Math.hypot(x, z)), roll: 0, fov }, maxIter: 400 });
    if (!fit || next.rmsPx < fit.rmsPx) fit = next;
  }
  return { fit, correspondences };
}

function wallColours(photo, render) {
  const mean = (list) => [0, 1, 2].map((c) => list.reduce((s, p) => s + p[c], 0) / list.length), p = mean(photo), r = mean(render), light = ([a, b, c]) => 0.2126 * a + 0.7152 * b + 0.0722 * c;
  const exposure = light(p) / Math.max(1, light(r)), delta = Math.hypot(...p.map((v, i) => v - Math.min(255, r[i] * exposure)));
  return { ok: delta <= 28 && exposure >= 0.65 && exposure <= 1.55, detail: `wall colour differs by ${delta.toFixed(1)} of 28 after matching the brightness (${exposure.toFixed(2)}, allowed 0.65 to 1.55)` };
}

/** Card, generated windows and likeness function of a generator building, from its own branch. */
async function generatorCard(config) {
  const load = (file) => import(pathToFileURL(path.join(config.root, 'experiments/v04-generator', file)).href);
  const [lib, { generateBuilding }, { evaluateWindowLikeness }] = await Promise.all([load('scripts/pipeline-lib.mjs'), load('src/generator.js'), load('src/likeness.js')]);
  const { raw, card, baseCard } = lib.loadAndResolveCard(path.join(config.root, config.card));
  return { photoFit: card.photoFit, built: generateBuilding(raw, lib.getLod2ForCard(card).lod2, { baseCard }), evaluateWindowLikeness };
}

export function checkFolders(photos, out) {
  if (!photos || !fs.existsSync(photos)) throw new Error('Give the folder with the reference photos: --photos <folder>');
  if (!out) throw new Error('Give a folder for the comparisons: --photo-out <folder>');
  for (const [name, folder] of [['The photo folder', photos], ['The comparison folder', out]]) {
    if (insideGit(folder)) throw new Error(`${name} is inside a Git checkout. Photos and pictures made from them stay outside`);
  }
}

export async function comparePhotos(session, config, photos, out, { grey = false, only = '' } = {}) {
  checkFolders(photos, out);
  const checks = [], { page } = session, dir = path.join(out, config.id), attribution = await page.textContent('footer');
  const selected = Object.entries(config.photos).filter(([name]) => name.includes(only));
  if (only && !selected.length) return [{ name: 'photo comparison', result: 'fail', detail: `No photo name contains "${only}"` }];
  for (const [name, photo] of selected) {
    const add = (result, detail) => checks.push({ name: `photo ${name}, camera calibration`, result, detail }), target = path.join(dir, `compare-${name}${grey ? '-grey' : ''}.jpg`);
    const source = [path.join(photos, config.id, photo.file), path.join(photos, photo.file)].find((f) => fs.existsSync(f));
    // A picture of an earlier run must not outlive a comparison that fails now.
    fs.rmSync(target, { force: true });
    if (!source) { add('not checked', `${photo.file} is not in the photo folder`); continue; }
    try {
      let size = photo, calibration, card = null;
      if (photo.fromCard) { card = await generatorCard(config); size = card.photoFit; calibration = rectifyFit(card.photoFit); }
      else if (photo.points) calibration = solveCamera(photo, config.axesDeg);
      else { const eye = turn(photo.camera.eye, config.axesDeg), look = turn(photo.camera.look, config.axesDeg); calibration = { fit: { ...photo.camera, eye, look }, correspondences: [] }; }
      calibration.wallSamples ??= photo.wallSamples;
      const { fit, correspondences } = calibration, { width, height } = size;
      await page.setViewportSize({ width, height });
      const { clearance } = await page.evaluate(([cam, w, h, g]) => window.__kit.setFittedCamera(cam, w, h, g), [{ ...fit, sunDirection: size.sunDirection, neighbours: photo.neighbours, fog: photo.fog }, width, height, grey]);
      const frame = await page.evaluate((points) => window.__kit.captureFittedFrame(points), correspondences.map((p) => p.world));
      const measured = correspondences.length ? measureFittedFrame(frame, fit, correspondences, width, height) : null, height0 = clearance === null ? 'unknown' : `${clearance.toFixed(1)} m`;
      if (measured && (measured.rmsPx > FIT.rmsPx || measured.maxPx > FIT.maxPx)) throw new Error(`refused: the camera does not fit (${measured.rmsPx} px on average, worst ${measured.maxPx} px; allowed ${FIT.rmsPx} and ${FIT.maxPx})`);
      const standing = clearance !== null && clearance >= FIT.clearance[0] && clearance <= FIT.clearance[1];
      if (measured && !standing && !photo.cameraHeightNote) throw new Error(`refused: the camera is ${height0} above the ground (allowed ${FIT.clearance.join(' to ')} m)`);
      fs.mkdirSync(dir, { recursive: true });
      const { photoRgb, renderRgb } = await buildFittedComparison(page, source, frame, target, calibration, measured, attribution);
      if (measured) add('pass', `${measured.rmsPx} px on average, worst ${measured.maxPx} px, at ${correspondences.length} marked points; camera ${height0} above the ground`);
      else add('not checked', `picture written, but the camera was set by eye: no marked points, so no measured error; camera ${height0} above the ground`);
      if (measured && !standing) checks.push({ name: `photo ${name}, camera height`, result: 'not checked', detail: `${height0} above the ground; ${photo.cameraHeightNote}` });
      if (photoRgb.length) { const c = wallColours(photoRgb, renderRgb); checks.push({ name: `photo ${name}, walls`, result: c.ok ? 'pass' : 'fail', detail: c.detail }); }
      if (calibration.windowBoxes?.length) { const w = card.evaluateWindowLikeness(card.built, fit, width, height, calibration.windowBoxes); checks.push({ name: `photo ${name}, windows`, result: w.ok ? 'pass' : 'fail', detail: `${w.matchedCount} of ${w.totalMarked} marked windows found, mean overlap ${w.meanIoU}` }); }
    } catch (error) { add('fail', error.message); }
  }
  await page.evaluate(() => window.__kit.clearFittedCamera());
  return checks;
}
