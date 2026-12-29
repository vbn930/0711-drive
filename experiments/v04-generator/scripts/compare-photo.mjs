// Captures standard views and compares a photo with the viewer's fitted framebuffer.
// Reference photos are read locally and never copied into the repository.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { fitCameraFromCorrespondences, projectPoint } from '../src/camera-fit.js';
import { evaluateWindowLikeness, evaluateWallColourLikeness } from '../src/likeness.js';

function rectifyFit(pf) {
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
    ctx.fillText(`Generated Model · Solver / framebuffer RMS ${fit.rmsPx} / ${measured.rmsPx} px`, W + 12, 23);
    ctx.fillText('50% Blend · Gold photo marks / cyan rendered marks', W * 2 + 12, 23);
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillText(attribution, W + 12, H + 53);
    return { b64: out.toDataURL('image/jpeg', 0.93).split(',')[1], photoRgb, renderRgb };
  }, { photoSrc: `data:image/${ext};base64,${photoB64}`, frame, calibration, measured, attribution });
  fs.writeFileSync(outPath, Buffer.from(res.b64, 'base64'));
  return res;
}

export async function captureBuildingShots({
  id,
  card,
  built,
  outDir,
  comparePhoto = null,
  viewerUrl = 'http://127.0.0.1:4192/experiments/v04-generator/viewer/index.html?test&bare',
  skipStandardViews = false,
}) {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const problems = [];
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(`${m.type()}: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    await page.goto(viewerUrl);
    await page.waitForFunction(() => window.__v04gen?.ready, null, { timeout: 45000 });

    if (!skipStandardViews) {
      const views = await page.evaluate((bid) => window.__v04gen.getStandardViewsFor?.(bid) || [], id);
      for (const [shotName, st] of views) {
        await page.evaluate(async (s) => {
          const v = window.__v04gen;
          v.clearFittedCamera?.();
          v.apply(s);
          if (s.mode === 'campus') await v.world.ensureLoaded(v.controls.target.x, v.controls.target.z);
          v.render();
          v.render();
        }, st);
        await page.screenshot({ path: path.join(outDir, `${shotName}.jpg`), type: 'jpeg', quality: 88 });
      }
    }

    if (problems.length) throw new Error(`Console errors during shots for ${id}: ${problems.join('; ')}`);
    if (!comparePhoto) return null;
    if (!card?.photoFit) throw new Error(`No photo calibration for ${id}`);

    const pf = card.photoFit;
    const calibration = rectifyFit(pf);
    const { fit, correspondences } = calibration;
    const outCmp = path.join(outDir, `${id}-photo-compare.jpg`);
    fs.rmSync(outCmp, { force: true });
    await page.setViewportSize({ width: pf.width, height: pf.height });
    const frame = await page.evaluate(async ({ bid, cam, w, h, points }) => {
      const viewer = window.__v04gen;
      viewer.setFittedCamera(bid, cam, w, h);
      await viewer.world.ensureLoaded(viewer.controls.target.x, viewer.controls.target.z);
      const frame = viewer.captureFittedFrame(bid, points);
      return {
        ...frame,
        ground: viewer.world.heights.heightAt(viewer.camera.position.x, viewer.camera.position.z),
        worldEyeY: viewer.camera.position.y,
        attribution: document.querySelector('footer').textContent,
      };
    }, {
      bid: id, cam: { ...fit, sunDirection: pf.sunDirection }, w: pf.width, h: pf.height,
      points: correspondences.map(({ world }) => world),
    });
    const measured = measureFittedFrame(frame, fit, correspondences, pf.width, pf.height);
    const eyeAboveGround = frame.ground == null ? null : +(frame.worldEyeY - frame.ground).toFixed(2);
    if (eyeAboveGround === null || eyeAboveGround < 0.8 || eyeAboveGround > 3) {
      throw new Error(`Comparison refused for ${id}: camera clearance ${eyeAboveGround ?? 'unavailable'} m`);
    }
    if (!fit.ok || measured.rmsPx > 12 || measured.maxPx > 20) {
      throw new Error(`Comparison refused for ${id}: solver / framebuffer RMS ${fit.rmsPx} / ${measured.rmsPx} px, framebuffer max ${measured.maxPx} px`);
    }
    if (problems.length) throw new Error(`Console errors during fitted capture for ${id}: ${problems.join('; ')}`);

    const { photoRgb, renderRgb } = await buildFittedComparison(page, comparePhoto, frame, outCmp, calibration, measured, frame.attribution);
    return {
      cameraFit: {
        rmsPx: fit.rmsPx, maxPx: fit.maxPx, ok: true, warning: null, measured, eyeAboveGround,
        eye: fit.eye, lens: calibration.lens ?? null, sunDirection: pf.sunDirection ?? null,
        points: correspondences.map(({ image }, i) => ({ photo: image, render: frame.pixels[i] })),
      },
      windowLikeness: built ? evaluateWindowLikeness(built, fit, pf.width, pf.height, calibration.windowBoxes || []) : null,
      wallColourLikeness: evaluateWallColourLikeness(photoRgb, renderRgb),
      compareImage: outCmp,
    };
  } finally {
    await browser.close();
  }
}
