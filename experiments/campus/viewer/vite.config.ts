import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CAMPUS_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(CAMPUS_ROOT, '..', '..');

const PILOT_DIR = path.join(CAMPUS_ROOT, 'fixtures', 'pilot');
const TEXTURES_DIR = path.join(CAMPUS_ROOT, 'fixtures', 'textures');
const GAME_MAP_FILE = path.join(REPO_ROOT, 'src', 'data', 'campus-map.json');

const MIME_BY_EXT: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.i16': 'application/octet-stream',
};

function sendStaticFile(filePath: string, res: ServerResponse): void {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.setHeader('Content-Type', MIME_BY_EXT[ext] ?? 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Cache-Control', 'public, max-age=60');
    fs.createReadStream(filePath).pipe(res);
  } catch {
    res.statusCode = 404;
    res.end('Not found');
  }
}

function safeResolve(
  baseDir: string,
  relPath: string,
): { path: string } | { error: 400 | 403 } {
  let decoded: string;
  try {
    decoded = decodeURIComponent(relPath.split('?')[0]);
  } catch {
    return { error: 400 };
  }
  const cleaned = decoded.replace(/^\/+/, '');
  const resolved = path.resolve(baseDir, cleaned);
  if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
    return { error: 403 };
  }
  return { path: resolved };
}

function campusDataMiddleware(
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
): void {
  const url = req.url ?? '';
  if (url === '/data/game-map.json' || url.startsWith('/data/game-map.json?')) {
    sendStaticFile(GAME_MAP_FILE, res);
    return;
  }
  if (url.startsWith('/data/pilot/')) {
    const target = safeResolve(PILOT_DIR, url.slice('/data/pilot/'.length));
    if ('error' in target) {
      res.statusCode = target.error;
      res.end(target.error === 400 ? 'Bad Request' : 'Forbidden');
      return;
    }
    sendStaticFile(target.path, res);
    return;
  }
  if (url.startsWith('/data/textures/')) {
    const target = safeResolve(TEXTURES_DIR, url.slice('/data/textures/'.length));
    if ('error' in target) {
      res.statusCode = target.error;
      res.end(target.error === 400 ? 'Bad Request' : 'Forbidden');
      return;
    }
    sendStaticFile(target.path, res);
    return;
  }
  next();
}

function serveCampusAssetsPlugin(): Plugin {
  return {
    name: 'serve-campus-assets',
    configureServer(server) {
      server.middlewares.use(campusDataMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(campusDataMiddleware);
    },
  };
}

export default defineConfig({
  plugins: [serveCampusAssetsPlugin()],
  server: {
    host: '127.0.0.1',
    port: 4180,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4180,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
