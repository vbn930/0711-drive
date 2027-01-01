// Windows launcher used by start-0711-drive.cmd (start-vaihingen-drive.cmd / .ps1 call it):
// install (if needed) -> fresh build -> loopback server -> verify -> open browser.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { manifestProblem } from './check-manifest.mjs';

const HOST = '127.0.0.1';
const DEFAULT_PORT = 4173;
const PORT_ATTEMPTS = 20;
const GAME_TITLE = '<title>0711 Drive';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class LaunchError extends Error {}

function parseArgs(argv) {
  const options = { port: DEFAULT_PORT, dev: false, open: true };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dev') options.dev = true;
    else if (argv[i] === '--no-open') options.open = false;
    else if (argv[i] === '--port') options.port = Number(argv[(i += 1)]);
    else throw new LaunchError(`알 수 없는 옵션: ${argv[i]} (사용 가능: --port <번호>, --dev, --no-open)`);
  }
  if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) {
    throw new LaunchError('--port 값은 1024~65535 사이의 정수여야 합니다.');
  }
  return options;
}

// package.json pins exact versions, so a plain string comparison detects stale installs.
function dependenciesReady() {
  // npm writes this file last, so its absence means an interrupted install.
  if (!existsSync(path.join(root, 'node_modules', '.package-lock.json'))) return false;
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  return Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }).every(([name, version]) => {
    const manifest = path.join(root, 'node_modules', name, 'package.json');
    return existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).version === version;
  });
}

function run(args, failureMessage) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) throw new LaunchError(failureMessage);
}

function installDependencies() {
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (!existsSync(npmCli)) {
    throw new LaunchError(
      `npm을 찾을 수 없습니다: ${npmCli}\n공식 Node.js 설치본 또는 Windows x64 .zip 배포판을 사용하세요.`,
    );
  }
  console.log('[1/3] 필요한 패키지를 설치합니다 (첫 실행은 인터넷 연결이 필요합니다)...');
  run(
    [npmCli, 'ci', '--no-audit', '--no-fund'],
    '패키지 설치에 실패했습니다. 인터넷 연결을 확인하고, 이 폴더에서 실행 중인 다른 게임 창을 닫은 뒤 다시 실행하세요.',
  );
}

function build() {
  console.log('[2/3] 현재 소스로 새로 빌드합니다...');
  const failure = '빌드에 실패했습니다. 예전 빌드는 실행하지 않습니다.';
  run([path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit'], failure);
  run([path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], failure);
}

function isAnswering(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOST, port });
    const done = (answering) => {
      socket.destroy();
      resolve(answering);
    };
    socket.setTimeout(1000, () => done(true));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function startServer({ port: firstPort, dev }) {
  const vite = await import('vite');
  const last = Math.min(firstPort + PORT_ATTEMPTS - 1, 65535);
  for (let port = firstPort; port <= last; port += 1) {
    // Windows may allow binding 127.0.0.1 beside a 0.0.0.0 listener, so probe first.
    if (await isAnswering(port)) {
      console.log(`포트 ${port}은(는) 사용 중입니다. 다음 포트를 시도합니다.`);
      continue;
    }
    const listen = { host: HOST, port, strictPort: true, open: false };
    let server;
    try {
      if (dev) {
        server = await vite.createServer({ root, server: listen });
        await server.listen();
      } else {
        server = await vite.preview({ root, preview: listen });
      }
      return { server, port };
    } catch (error) {
      await server?.close();
      if (!/already in use|EADDRINUSE|EACCES/.test(String(error?.message))) throw error;
      console.log(`포트 ${port}을(를) 열 수 없습니다. 다음 포트를 시도합니다.`);
    }
  }
  throw new LaunchError(`포트 ${firstPort}~${last}이(가) 모두 사용 중입니다. --port <번호>로 다른 포트를 지정하세요.`);
}

async function fetchBytes(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new LaunchError(`${url} 응답 오류: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

// The server must answer with this game, and in preview mode with the files just built.
async function verify(url, dev) {
  const html = (await fetchBytes(url)).toString('utf8');
  if (!html.includes(GAME_TITLE)) throw new LaunchError(`${url} 이(가) 0711 Drive를 제공하지 않습니다.`);
  // The 3D campus is streamed from world/, so a server without it is useless.
  const manifestUrl = new URL('world/campus/manifest.json', url);
  const problem = manifestProblem((await fetchBytes(manifestUrl)).toString('utf8'));
  if (problem) throw new LaunchError(`${manifestUrl} 을(를) 읽을 수 없습니다: ${problem}`);
  if (dev) return;
  const dist = path.join(root, 'dist');
  if (html !== readFileSync(path.join(dist, 'index.html'), 'utf8')) {
    throw new LaunchError('서버 응답이 방금 빌드한 index.html과 다릅니다.');
  }
  for (const [, asset] of html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)) {
    if (!(await fetchBytes(new URL(asset, url))).equals(readFileSync(path.join(dist, asset)))) {
      throw new LaunchError(`서버가 제공한 ${asset} 이(가) 방금 빌드한 파일과 다릅니다.`);
    }
  }
}

function openBrowser(url) {
  const manual = () => console.log(`브라우저를 자동으로 열지 못했습니다. 직접 여세요: ${url}`);
  const rundll32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe');
  const child = spawn(rundll32, ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' });
  child.once('error', manual);
  child.unref();
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  process.chdir(root);
  // npm lifecycle scripts call "node", which a portable toolchain does not put on PATH.
  process.env.PATH = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`;

  if (!dependenciesReady()) installDependencies();
  if (!options.dev) build();

  console.log('[3/3] 로컬 서버를 시작합니다...');
  const { server, port } = await startServer(options);
  const url = `http://${HOST}:${port}/`;
  try {
    await verify(url, options.dev);
  } catch (error) {
    await server.close();
    throw error;
  }

  console.log(`\n준비 완료: ${url}`);
  console.log('게임을 하는 동안 이 창을 열어 두세요. 창을 닫거나 Ctrl+C를 누르면 서버가 종료됩니다.');
  if (options.open) openBrowser(url);
}

main().catch((error) => {
  console.error(`\n[오류] ${error instanceof LaunchError ? error.message : (error?.stack ?? error)}`);
  process.exit(1);
});
