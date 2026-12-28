import fs from 'node:fs';
import path from 'node:path';

/**
 * Maps static world asset trees into dev server URLs and dist/ build output:
 *   world/pilot/**    <- experiments/campus/fixtures/pilot/
 *   world/textures/** <- experiments/campus/fixtures/textures/
 *   world/derived/**  <- assets/world/
 */
const DEFAULT_MOUNTS = [
  { urlPrefix: 'world/pilot', sourceRel: 'experiments/campus/fixtures/pilot' },
  { urlPrefix: 'world/textures', sourceRel: 'experiments/campus/fixtures/textures' },
  { urlPrefix: 'world/derived', sourceRel: 'assets/world' },
];

const MIME_TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.i16': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

function isSafeRelativePath(relPath) {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\')) return false;
  const segments = relPath.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') return false;
  }
  return true;
}

function copyTreeByteForByte(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.gitkeep') continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeByteForByte(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

export function worldAssetsPlugin(mounts = DEFAULT_MOUNTS) {
  let rootDir = process.cwd();
  let outDir = path.resolve(rootDir, 'dist');

  return {
    name: 'vite-world-assets',

    configResolved(config) {
      rootDir = config.root;
      outDir = path.resolve(rootDir, config.build.outDir);
    },

    configureServer(server) {
      const resolvedMounts = mounts.map((m) => ({
        prefix: `/${m.urlPrefix.replace(/^\/+|\/+$/g, '')}/`,
        sourceDir: path.resolve(rootDir, m.sourceRel),
      }));

      server.middlewares.use((req, res, next) => {
        if (!req.url || (req.method !== 'GET' && req.method !== 'HEAD')) {
          next();
          return;
        }

        const rawPath = req.url.split(/[?#]/, 1)[0];
        let decodedPath;
        try {
          decodedPath = decodeURIComponent(rawPath);
        } catch {
          res.statusCode = 400;
          res.end('Bad Request');
          return;
        }

        const mount = resolvedMounts.find((m) => decodedPath.startsWith(m.prefix));
        if (!mount) {
          next();
          return;
        }

        const relPath = decodedPath.slice(mount.prefix.length);
        if (!isSafeRelativePath(relPath) || path.basename(relPath) === '.gitkeep') {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }

        const fullPath = path.resolve(mount.sourceDir, relPath);
        const relCheck = path.relative(mount.sourceDir, fullPath);
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }

        let stat;
        try {
          stat = fs.statSync(fullPath);
        } catch {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }

        if (!stat.isFile()) {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', getMimeType(fullPath));
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader('Cache-Control', 'no-cache');

        if (req.method === 'HEAD') {
          res.end();
          return;
        }

        const stream = fs.createReadStream(fullPath);
        stream.on('error', () => {
          if (!res.headersSent) res.statusCode = 500;
          res.end();
        });
        stream.pipe(res);
      });
    },

    writeBundle() {
      for (const m of mounts) {
        const srcDir = path.resolve(rootDir, m.sourceRel);
        const dstDir = path.resolve(outDir, m.urlPrefix);
        copyTreeByteForByte(srcDir, dstDir);
      }
    },
  };
}

export default worldAssetsPlugin;
