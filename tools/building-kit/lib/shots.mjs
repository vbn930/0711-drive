// The standard pictures of one building and their overview page.
import fs from 'node:fs';
import path from 'node:path';
import { shotList } from './views.js';

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export async function takeShots(session, config, folder, filter = '', grey = false) {
  const { page } = session, dir = path.join(folder, grey ? 'pictures-grey' : 'pictures'), all = shotList(await page.evaluate(() => window.__kit.views)), shots = all.filter((s) => s.name.includes(filter)), notes = [];
  if (!shots.length) throw new Error(`No picture name contains "${filter}". Names: ${all.map((s) => s.name).join(', ')}`);
  fs.mkdirSync(dir, { recursive: true });
  // Pictures of an earlier run must not stand beside new ones.
  if (!filter) for (const f of fs.readdirSync(dir)) if (f.endsWith('.jpg')) fs.rmSync(path.join(dir, f));
  for (const shot of shots) {
    const info = await page.evaluate(([s, clay]) => window.__kit.show({ time: s.time, lod: 'near', clay, trees: 'off', view: s.view }), [shot, grey ? 'on' : 'off']), file = path.join(dir, `${shot.name}.jpg`);
    if (shot.pair) fs.writeFileSync(file, Buffer.from(await page.evaluate(() => window.__kit.pairPicture(0.9)), 'base64'));
    else {
      const { size } = config.views[shot.view] ?? {};
      if (size) { await page.setViewportSize({ width: size[0], height: size[1] }); await page.evaluate(() => window.__kit.show()); }
      await page.screenshot({ path: file, type: 'jpeg', quality: 90 });
      if (size) await page.setViewportSize({ width: 1600, height: 900 });
    }
    notes.push({ ...shot, ...info });
  }
  if (!filter) fs.writeFileSync(`${dir}.html`, overview(config, notes, path.basename(dir)));
  return notes;
}

function overview(config, notes, dir) {
  const groups = Map.groupBy(notes, (n) => n.group);
  const figure = (n) => `<figure${n.pair ? ' class="wide"' : ''}><a href="${dir}/${n.name}.jpg"><img loading="lazy" src="${dir}/${n.name}.jpg" alt="${n.name}"></a><figcaption>${n.name}${n.neighbours ? '' : ' (neighbours hidden)'}</figcaption></figure>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escape(config.name)}</title>
<style>body{font:14px/1.4 system-ui;margin:20px;background:#f3f5f7;color:#111a24}section{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:12px}figure{margin:0;background:#fff;padding:6px;border-radius:6px}.wide{grid-column:span 2}img{width:100%;display:block}</style>
<h1>${escape(config.name)}</h1><p>Click a picture and judge it at full size. This page is only a list.</p>
${[...groups].map(([title, list]) => `<h2>${escape(title)}</h2><section>${list.map(figure).join('\n')}</section>`).join('\n')}
<footer>Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert) · © OpenStreetMap contributors (ODbL)</footer></html>\n`;
}

/** Checks that only the real renderer can answer. */
export async function rendererChecks(session, config) {
  const out = [];
  for (const lod of ['near', 'far']) {
    const m = await session.page.evaluate((l) => window.__kit.measure(l), lod), limit = config.limits[lod];
    out.push({ lod, name: 'drawn by the renderer', result: Number.isSafeInteger(m.triangles) && m.triangles > 0 && m.triangles <= limit.triangles && Number.isSafeInteger(m.drawCalls) && m.drawCalls > 0 && m.drawCalls <= limit.drawCalls && m.ownTextures === 0 ? 'pass' : 'fail', detail: `${m.triangles} triangles, ${m.drawCalls} draw calls, ${m.textures} shared textures (${m.textureBytes} bytes), ${m.ownTextures} own, geometry ${m.geometryBytes} bytes` });
    const s = await session.page.evaluate((l) => window.__kit.show({ view: 'north-30', time: 'day', lod: l }), lod);
    out.push({ lod, name: 'whole scene', result: Number.isSafeInteger(s.triangles) && s.triangles > 0 && Number.isSafeInteger(s.drawCalls) && s.drawCalls > 0 ? 'info' : 'fail', detail: `north-30 with shadows: ${s.triangles} triangles, ${s.drawCalls} draw calls` });
  }
  return out;
}
export const consoleCheck = (problems) => ({ name: 'browser messages', result: problems.length ? 'fail' : 'pass', detail: problems.length ? problems.slice(0, 3).join(' | ') : 'no errors or warnings' });
