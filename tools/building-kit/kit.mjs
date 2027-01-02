// The building kit: one tool for every configured building. See README.md.
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { listIds, loadConfig, REPO } from './lib/config.mjs';
import { commandChecks, geometryChecks } from './lib/verify.mjs';
import { waitForQuiet } from './lib/quiet.mjs';
import { label, reportText, summary } from './lib/report.mjs';

const HELP = `node tools/building-kit/kit.mjs <command> <building or all> [options]
  list                      configured buildings
  copy <building> <branch or commit>   fixed copy of another branch in .copies, used from then on
  view <building>           viewer in the browser, until Ctrl+C
  shots <building|all>      standard pictures and pictures.html   [--only <part of a name>] [--grey]
  photos <building|all>     photo comparison   --photos <folder> --photo-out <folder outside Git> [--only <part>] [--grey]
  verify <building|all>     all checks without pictures
  check <building|all>      verify, shots and photos, with a report   [--photos ... --photo-out ...]
  refine <building|queue>   connected refinement flow   [--photos <folder>] [--out <folder outside Git>] [--before <model dir or git ref>] [--review <file>]
  --out <folder>            where results go (default output/building-kit, ignored by Git)`;

function parse(argv) {
  const words = [], options = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { words.push(argv[i]); continue; }
    const key = argv[i].slice(2);
    if (Object.hasOwn(options, key)) throw new Error(`Duplicate option --${key}`);
    if (key === 'grey') options.grey = true;
    else if (['out', 'photos', 'photo-out', 'only', 'before', 'review'].includes(key) && argv[i + 1] && !argv[i + 1].startsWith('--')) options[key] = argv[++i];
    else throw new Error(`Unknown or incomplete option --${key}\n${HELP}`);
  }
  const allowed = { list: [], view: [], shots: ['out', 'only', 'grey'], photos: ['photos', 'photo-out', 'only', 'grey'], verify: ['out'], check: ['out', 'photos', 'photo-out'], copy: [], refine: ['photos', 'out', 'before', 'review'] };
  const command = words[0];
  if (!Object.hasOwn(allowed, command) || words.length !== ({ list: 1, copy: 3 }[command] ?? 2)) throw new Error(HELP);
  for (const key of Object.keys(options)) if (!allowed[command].includes(key)) throw new Error(`--${key} is not valid for ${command}`);
  return { words, options };
}

async function main() {
  const { words: [command, target, ref], options } = parse(process.argv.slice(2));
  if (command === 'list') { for (const id of listIds()) { const c = loadConfig(id), there = fs.existsSync(c.files.near) && fs.existsSync(c.files.far); console.log(`${id.padEnd(14)} ${c.kind.padEnd(10)} ${c.name}${there ? '' : '  (model files not found, see roots.local.json)'}`); } return 0; }
  if (command === 'copy' && target && ref) {
    loadConfig(target);
    const { name, commit } = (await import('./lib/copies.mjs')).makeCopy(target, ref);
    console.log(`${target} is now read from .copies/${name} (commit ${commit})`);
    return 0;
  }
  if (command === 'refine') {
    const { printQueue } = await import('./lib/refine.mjs');
    if (target === 'queue') { console.log(printQueue()); return 0; }
    const { refineBuilding } = await import('./lib/refine.mjs');
    const result = await refineBuilding({ id: target, photos: options.photos, out: options.out, before: options.before, reviewFile: options.review });
    console.log(result.report);
    return result.exitCode;
  }
  if (!['view', 'shots', 'photos', 'verify', 'check'].includes(command) || !target || (command === 'view' && target === 'all')) { console.log(HELP); return 2; }
  if (options.only && command === 'check') throw new Error('check always runs everything; use shots or photos with --only');
  if (options.grey && command === 'check') throw new Error('--grey is for shots and photos');
  const configs = (target === 'all' ? listIds() : [target]).map(loadConfig), out = path.resolve(options.out ?? path.join(REPO, 'output/building-kit'));
  const { startServer, startSession } = await import('./lib/session.mjs');
  if (command === 'view') { const server = await startServer(); console.log(`${server.url(target)}\nCtrl+C ends the viewer.`); return new Promise(() => {}); }
  const { comparePhotos, checkFolders } = await import('./lib/photos.mjs'), { consoleCheck, rendererChecks, takeShots } = await import('./lib/shots.mjs');
  const wantsPhotos = command === 'photos' || (command === 'check' && (options.photos || options['photo-out']));
  if (wantsPhotos) checkFolders(options.photos, options['photo-out']);
  const verifies = ['verify', 'check'].includes(command);

  // Two buildings are rebuilt and measured at a time, while the one browser page takes pictures.
  const missingFiles = (c) => ['near', 'far'].filter(lod => !fs.existsSync(c.files[lod]));
  const background = new Map();
  if (verifies) {
    let queue = configs.filter(c => !missingFiles(c).length);
    const jobs = new Map(configs.map((c) => { let done; const p = new Promise((r) => { done = r; }); return [c.id, { p, done }]; }));
    const work = async () => { for (let c; (c = queue.shift());) { try { await waitForQuiet(); jobs.get(c.id).done((await Promise.all([geometryChecks(c.id), commandChecks(c)])).flat()); } catch (error) { jobs.get(c.id).done([{ name: 'verify', result: 'fail', detail: error.message }]); } } };
    work(); work();
    for (const [id, { p, done }] of jobs) {
      const missing = missingFiles(configs.find(c => c.id === id));
      if (missing.length) done([{ name: 'model files', result: 'not checked', detail: `Missing ${missing.join(', ')} GLB; see roots.local.json` }]);
      background.set(id, p);
    }
  }
  const table = [];
  // Invalidate prior reports before starting the browser: an abort is never a stale PASS.
  if (verifies) {
    fs.rmSync(path.join(out, 'report.md'), { force: true });
    for (const config of configs) {
      const folder = path.join(out, config.id);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'report.md'), '# Verification incomplete: run did not finish\n');
      fs.writeFileSync(path.join(folder, 'report.json'), JSON.stringify({ id: config.id, verdict: 'INCOMPLETE', checks: [{ name: 'verification', result: 'not checked', detail: 'run did not finish' }], pictures: [] }));
    }
  }
  const session = configs.some(c => !missingFiles(c).length) ? await startSession() : null;
  try {
    for (const config of configs) {
      const start = performance.now(), folder = path.join(out, config.id), checks = [];
      let shots = [];
      try {
        if (missingFiles(config).length) checks.push({ name: 'viewer', result: 'not checked', detail: `Missing ${missingFiles(config).join(', ')} GLB` });
        else {
          await session.open(config.id);
          if (verifies) checks.push(...await rendererChecks(session, config));
          if (['shots', 'check'].includes(command)) shots = await takeShots(session, config, folder, options.only, options.grey);
          if (wantsPhotos && Object.keys(config.photos).length) checks.push(...await comparePhotos(session, config, options.photos, options['photo-out'], { grey: options.grey, only: options.only }));
          checks.push(consoleCheck(session.problems()));
        }
      } catch (error) { checks.push({ name: 'viewer', result: 'fail', detail: error.message }); }
      if (command === 'check' || command === 'photos') {
        if (!Object.keys(config.photos).length) checks.push({ name: 'photo comparison', result: 'not checked', detail: 'the config has no photos' });
        else if (!wantsPhotos) checks.push({ name: 'photo comparison', result: 'not checked', detail: 'no photo folder was given' });
      }
      if (shots.length) checks.push({ name: 'visual quality', result: 'not checked', detail: 'pictures were captured, not judged' });
      if (command === 'verify') checks.push({ name: 'pictures and photos', result: 'not checked', detail: 'verify takes no pictures; use check' });
      const all = [...(verifies ? await background.get(config.id) : []), ...checks], s = summary(all);
      if (verifies) {
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, 'report.md'), reportText(config, all, shots));
        fs.writeFileSync(path.join(folder, 'report.json'), `${JSON.stringify({ id: config.id, verdict: s.verdict, checks: all, pictures: shots }, null, 1)}\n`);
      }
      const seconds = ((performance.now() - start) / 1000).toFixed(1);
      table.push({ config, s, seconds });
      console.log(`${config.id}: ${s.verdict}, ${s.passed.length} passed, ${s.failed.length} failed, ${s.accepted.length} accepted, ${s.open.length} not checked, ${shots.length} pictures, ${seconds} s`);
      for (const c of [...s.failed, ...(command === 'photos' ? all.filter((x) => x.result !== 'fail') : s.open)]) console.log(`  ${c.result}: ${label(c)}. ${c.detail}`);
    }
  } finally { await session?.close(); }
  if (verifies && configs.length > 1) fs.writeFileSync(path.join(out, 'report.md'), ['# All buildings', '', '| Building | Result | Failed | Accepted | Not checked |', '| --- | --- | --- | --- | --- |', ...table.map(({ config: c, s }) => `| [${c.name}](${c.id}/report.md) | ${s.verdict} | ${s.failed.map(label).join(', ') || 'none'} | ${s.accepted.map(label).join(', ') || 'none'} | ${s.open.map(label).join(', ') || 'none'} |`), '', 'Pictures were taken, not judged. Look at them at full size before calling a building done.', ''].join('\n'));
  if (command !== 'verify') console.log(`Results: ${command === 'photos' ? path.resolve(options['photo-out']) : out}\nThe pictures still have to be looked at, at full size.`);
  return table.some(({ s }) => s.failed.length) ? 1 : table.every(({ s }) => s.passed.length === 0) || (command === 'photos' && table.every(({ s }) => !s.passed.some(c => c.name.startsWith('photo ')))) ? 2 : 0;
}
main().then((code) => process.exit(code), (error) => { console.error(error.message); process.exit(2); });
