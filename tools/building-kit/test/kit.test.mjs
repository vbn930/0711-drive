// node --test tools/building-kit/test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { box, makeFrame, paint } from '../parts/frame.js';
import { packToGlb } from '../parts/glb-writer.js';
import { MeshCollector } from '../parts/mesh-builder.js';
import { SHARED_MATERIALS } from '../parts/shared-palette.js';
import { projectPoint } from '../lib/camera-fit.js';
import { makeCopy, removeCopy } from '../lib/copies.mjs';
import { insideGit, LIMITS, listIds, loadConfig, REPO, validateConfig } from '../lib/config.mjs';
import { parseGlb } from '../lib/glb.mjs';
import { bestShift, heightMap, terrainAt } from '../lib/lod2.mjs';
import { decodeManifestPackRaw } from '../../../scripts/world/heights-pack.mjs';
import { checkFolders, solveCamera } from '../lib/photos.mjs';
import { quietUntil, waitForQuiet } from '../lib/quiet.mjs';
import { reportText, summary } from '../lib/report.mjs';
import { meshChecks, worldChecks } from '../lib/verify.mjs';
import { compass, shotList, standardViews, turn } from '../lib/views.js';

const F = makeFrame(0, 0, 0), wall = paint('concrete_precast', '#cdcbc5'), dark = paint('concrete', '#55504a'), materials = Object.keys(SHARED_MATERIALS);
const model = (draw, change = () => {}) => { const mesh = new MeshCollector(); draw(mesh); const set = mesh.finalize(); change(set); return parseGlb(Buffer.from(packToGlb('m', set))); };
const block = (mesh) => box(mesh, F, wall, [0, 10], [0, 8], [0, 6]);
const checks = (m, options = {}, limits = LIMITS.near) => Object.fromEntries(meshChecks(m, limits, { materials, closed: ['near'], flatNormals: true, ...options }).map((c) => [c.name, c.result]));

test('a clean closed block passes every mesh check', () => {
  assert.deepEqual([...new Set(Object.values(checks(model(block))))], ['pass']);
});
test('each fault is found by its own check', () => {
  const faults = {
    'zero-area triangles': model(block, ({ parts: [p] }) => { p.index[1] = p.index[0]; }),
    'broken triangles': model(block, ({ parts: [p] }) => { p.index[0] = 60000; }),
    normals: model(block, ({ parts: [p] }) => { [p.index[0], p.index[1]] = [p.index[1], p.index[0]]; }),
    'closed surfaces': model((m) => box(m, F, wall, [0, 10], [0, 8], [0, 6], 62)),
    'holes seen from outside': model((m) => box(m, F, wall, [0, 10], [0, 8], [0, 6], 62)),
    flicker: model((m) => { block(m); box(m, F, dark, [2, 5], [2, 5], [4, 6]); }),
  };
  for (const [name, m] of Object.entries(faults)) assert.equal(checks(m)[name], 'fail', name);
  const limits = { triangles: 11, drawCalls: 0.5, bytes: 10 }, small = checks(model(block), {}, limits);
  for (const name of ['triangles', 'draw calls', 'file size']) assert.equal(small[name], 'fail', name);
  assert.equal(checks({ ...model(block), images: 1 })['embedded pictures'], 'fail');
  assert.equal(checks(model(block), { materials: [] })['shared materials'], 'fail');
});
test('the same overlap inside a solid is not called flicker', () => {
  const m = model((mesh) => { box(mesh, F, wall, [-5, 15], [-5, 15], [-5, 12]); block(mesh); box(mesh, F, dark, [2, 5], [2, 5], [4, 6]); });
  assert.equal(checks(m).flicker, 'pass');
});
test('a model without "closed" is reported as not checked, never as passed', () => {
  assert.equal(checks(model(block), { closed: undefined })['closed surfaces'], 'not checked');
});

test('position: a shifted or turned model does not match its LoD2 body', () => {
  const grid = { x0: 0, z0: 0, nx: 60, nz: 60, step: 0.5 }, plate = (dx, h) => [[[8 + dx, h, 8], [20 + dx, h, 8], [20 + dx, h, 14], [8 + dx, h, 14]]];
  const step = (dx) => [plate(dx, 5), [plate(dx, 9)[0].map(([x, y, z]) => [x * 0.5 + dx * 0.5 + 4, y, z])]], { best } = bestShift(heightMap(step(2), grid), heightMap(step(0), grid), 60, 60, 6);
  assert.deepEqual([best.dx, best.dz], [4, 0]);
  const config = loadConfig('nwz2'), near = parseGlb(fs.readFileSync(config.files.near)), far = parseGlb(fs.readFileSync(config.files.far));
  const position = (c) => worldChecks(c, near, far).checks.find((x) => x.name === 'LoD2 position').result;
  assert.equal(position(config), 'pass');
  assert.equal(position({ ...config, position: [config.position[0] + 2, 0, config.position[2]] }), 'fail');
  assert.ok(Number.isFinite(terrainAt(config.position[0], config.position[2])));
});

test('every config is valid, and limits can only be lowered', () => {
  for (const id of listIds()) loadConfig(id);
  const good = JSON.parse(fs.readFileSync(new URL('../buildings/iz.json', import.meta.url)));
  assert.deepEqual(validateConfig(good), []);
  const bad = (change) => validateConfig({ ...good, ...change }).join();
  assert.match(bad({ limits: { near: { triangles: 30001 } } }), /must not be higher/);
  assert.match(bad({ accepted: { flicker: 'it looks fine to me' } }), /cannot be accepted/);
  assert.match(bad({ accepted: { 'LoD2 outline': 'ok' } }), /needs a reason/);
  assert.match(bad({ colour: 1 }), /unknown key/);
  assert.match(bad({ near: '../x.glb' }), /inside the repository/);
});

test('standard pictures: the same names for every building, sides follow the compass', () => {
  const box0 = { min: [0, 4, 0], max: [60, 15, 27] };
  assert.deepEqual(compass(0), { north: [2, -1], south: [2, 1], east: [0, 1], west: [0, -1] });
  assert.deepEqual(compass(-76.996), { north: [0, -1], south: [0, 1], east: [2, -1], west: [2, 1] });
  const names = shotList(standardViews(box0, 0)).map((s) => s.name);
  assert.equal(names.length, 22);
  assert.deepEqual(shotList(standardViews(box0, -77)).map((s) => s.name), names);
  for (const id of listIds()) assert.deepEqual(shotList(standardViews(box0, 0, loadConfig(id).views)).map((s) => s.name).slice(0, 22), names, id);
  assert.equal(new Set(names).size, 22);
  const { eye } = standardViews(box0, 0)['east-30'];
  assert.equal(eye[0], 90);
});

test('photo camera: a rough start finds the true camera', () => {
  const cam = { eye: [-20, 3, 40], yaw: -0.5, pitch: 0.1, roll: 0.01, fov: 55 }, size = { width: 1200, height: 800 };
  const points = [[0, 0, 0], [10, 0, 0], [0, 9, 0], [10, 9, 0], [10, 0, -12], [10, 9, -12]].map((p) => ['corner', turn(p, 20), projectPoint(cam, p, 1200, 800).slice(0, 2)]);
  const { fit } = solveCamera({ ...size, points, start: { eye: turn([-14, 5, 33], 20), look: turn([5, 4, 0], 20) } }, -20);
  assert.ok(fit.rmsPx < 0.5, `${fit.rmsPx} px`);
});
test('photo comparison refuses every folder in a Git checkout, also through a link', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-')), link = path.join(outside, 'link');
  try {
    assert.equal(insideGit(outside), false);
    assert.equal(insideGit(path.join(REPO, 'output/not/there/yet')), true);
    fs.symlinkSync(REPO, link, 'junction');
    assert.equal(insideGit(path.join(link, 'new')), true);
    assert.throws(() => checkFolders(outside, path.join(REPO, 'output')), /Git checkout/);
    assert.throws(() => checkFolders(path.join(REPO, 'src'), outside), /Git checkout/);
    assert.throws(() => checkFolders(outside), /photo-out/);
    checkFolders(outside, path.join(outside, 'out'));
  } finally { if (fs.existsSync(link)) fs.unlinkSync(link); fs.rmSync(outside, { recursive: true }); }
});
test('report: missing checks and pictures nobody looked at stay open points', () => {
  const list = [{ name: 'a', result: 'pass', detail: '' }, { name: 'b', result: 'not checked', detail: 'no photo' }], text = reportText({ name: 'X' }, list, [{ name: 'north-10', neighbours: true, cameraAboveGround: 2 }]);
  assert.equal(summary(list).verdict, 'INCOMPLETE');
  assert.match(text, /Not checked: b/); assert.match(text, /Nobody has judged them/);
  assert.equal(summary([...list, { name: 'c', result: 'fail', detail: '' }]).verdict, 'FAIL');
});
test('quiet lock: holds until its time or its removal, an unreadable time holds', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-quiet-')), file = path.join(dir, 'lock');
  try {
    assert.equal(quietUntil(file), null);
    fs.writeFileSync(file, 'holder=x\r\nuntil=2026-01-01T12:00:00+01:00\r\n');
    assert.equal(quietUntil(file, Date.parse('2026-01-01T10:59:59Z')), Date.parse('2026-01-01T11:00:00Z'));
    assert.equal(quietUntil(file, Date.parse('2026-01-01T11:00:00Z')), null);
    fs.writeFileSync(file, 'holder=x\nuntil=soon\n');
    assert.equal(quietUntil(file), Infinity);
    let free = false;
    const waiting = waitForQuiet({ file, every: 10 }).then(() => { free = true; });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(free, false);
    fs.unlinkSync(file);
    await waiting;
    assert.equal(free, true);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
test('copy: unpacks a commit, notes it, drops the older copy and never follows the link to node_modules', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-copy-')), rootsFile = path.join(base, 'roots.json'), copies = path.join(base, 'copies');
  try {
    fs.writeFileSync(rootsFile, '{"sculta":"x"}');
    fs.mkdirSync(path.join(copies, 'mensa-0123456789'), { recursive: true });
    fs.mkdirSync(path.join(copies, 'mensa-new-0123456789'));
    assert.throws(() => makeCopy('mensa', 'no-such-branch', { base: copies, rootsFile }), /not a branch or commit/);
    const { name, dir } = makeCopy('mensa', 'HEAD', { base: copies, rootsFile });
    assert.deepEqual(fs.readdirSync(copies).sort(), [name, 'mensa-new-0123456789'].sort());
    assert.ok(fs.existsSync(path.join(dir, 'package.json')));
    const roots = JSON.parse(fs.readFileSync(rootsFile, 'utf8'));
    assert.equal(roots.sculta, 'x');
    assert.equal(path.resolve(REPO, roots.mensa), dir);
    removeCopy(name, copies);
    assert.equal(fs.existsSync(dir), false);
    assert.ok(fs.existsSync(path.join(REPO, 'node_modules/three/package.json')));
    assert.throws(() => removeCopy('..', copies), /No copy/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
test('config rejects malformed or bypassed caps and blank accepted reasons', () => {
  const good = JSON.parse(fs.readFileSync(new URL('../buildings/iz.json', import.meta.url)));
  const empty = { areaM2: 0, triangles: 0, hash: '0'.repeat(64) };
  const validFingerprint = { note: 'Window blinds: Interior light is visible through the fabric.', near: empty, far: empty };
  assert.deepEqual(validateConfig({ ...good, lampFingerprint: validFingerprint }), []);
  for (const change of [
    { limits: { near: { triangles: '30000' } } }, { limits: { typo: {} } },
    { limits: { near: { drawCalls: 1.5 } } }, { limits: { near: null } }, { limits: [] },
    { accepted: { 'LoD2 outline': '          ' } }, { accepted: { 'LoD2 outline': 'wrong\nreason text' } },
    { ground: { points: [[0,0],[1,1],[2,2]], bottom: 1 } }, { lod2: ['',''] },
    { lampAreas: [] },
    { lampFingerprint: { ...validFingerprint, note: 'Window blinds\nneed a note' } },
    { lampFingerprint: { ...validFingerprint, note: 'Reviewed this model' } },
    { lampFingerprint: { ...validFingerprint, near: { ...empty, hash: 'bad' } } },
    { lampFingerprint: { ...validFingerprint, far: undefined } },
  ]) assert.ok(validateConfig({...good,...change}).length, JSON.stringify(change));
});
test('world hard failures are not bypassed by accepted reasons or absent terrain', () => {
  const moved = (m,axis,offset,scale=1) => ({...m,parts:m.parts.map(p=>({...p,position:p.position.map((v,i)=>i%3===axis?v*scale+offset:v)}))});
  const get = (c,n,f,k) => worldChecks(c,n,f).checks.find(x=>x.name===k)?.result;
  for (const id of ['informatik','iz']) {
    const c=loadConfig(id), n=parseGlb(fs.readFileSync(c.files.near)), f=parseGlb(fs.readFileSync(c.files.far));
    const baseline=worldChecks(c,n,f);
    assert.deepEqual(baseline.checks.filter(x=>x.result==='fail'),[],id);
    assert.equal(get(c,n,moved(f,0,500),'far model box'),'fail');
    assert.equal(get(c,n,moved(f,0,2),'far model box'),'fail');
    const accepted=Object.fromEntries(['LoD2 position','LoD2 top height','LoD2 footprint covered','LoD2 outline'].map(k=>[k,'a documented intended discrepancy']));
    assert.equal(get({...c,accepted},moved(n,0,500),moved(f,0,500),'LoD2 overlap evidence'),'fail');
    let top=baseline.model.max[1];
    assert.equal(get(c,moved(n,1,top*.9,.1),moved(f,1,top*.9,.1),'LoD2 bottom height'),'fail');
    assert.equal(get({...c,ground:{points:[[0,0],[3000,0],[0,20]],bottom:-1000}},n,f,'foundation in the ground'),'fail');
  }
  assert.throws(()=>bestShift(new Float32Array(400).fill(NaN),new Float32Array(400).fill(NaN),20,20,6),/No finite/);
  // 189e030 switched the kit from source-DGM Float64 arithmetic to the game's
  // packed int16 -> Float32 vertex decode followed by SW–NE triangulation.
  // This real point is the diagonal midpoint (fx=fz=0.5) of cell (94,6)
  // in c_2030_21593. NE=336 cm and SW=-474 cm (LE bytes 50 01, 26 fe)
  // in both the surveyed and gameplay packs. The old unrounded midpoint was
  // -0.69 m; rounding each vertex first is NOT Math.fround(-0.69).
  const campus=path.join(REPO,'assets/world/campus');
  const manifest=JSON.parse(fs.readFileSync(path.join(campus,'manifest.json'),'utf8'));
  const chunk=manifest.chunks.find(c=>c.id==='c_2030_21593'),t=chunk.terrain;
  assert.deepEqual([chunk.worldPosition[0],chunk.worldPosition[2],t.width,t.height,t.spacing,t.scale,t.offset],[-500,500,101,101,2.5,0.01,0]);
  const pack=decodeManifestPackRaw(manifest,fs.readFileSync(path.join(campus,'heights.bin')));
  const raw=(col,row)=>pack.readInt16LE(t.byteOffset+2*(row*t.width+col));
  assert.equal(raw(95,6),336);
  assert.equal(raw(94,7),-474);
  const expected=(Math.fround(336*.01)+Math.fround(-474*.01))/2;
  assert.equal(expected,-0.6899999380111694);
  assert.equal(terrainAt(-263.75,516.25),expected);
});
test('report never treats empty or unknown results as pass', () => {
  assert.equal(summary([]).verdict,'INCOMPLETE');
  assert.equal(summary([{name:'x',result:'accepted',detail:'intentional'}]).verdict,'INCOMPLETE');
  assert.throws(()=>summary([{name:'x',result:'not_checked'}]),/Unknown check/);
});
