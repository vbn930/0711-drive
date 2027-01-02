import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * Maps static world asset trees into dev server URLs and dist/ build output:
 *   world/campus/**   <- assets/world/campus/
 *   world/textures/** <- experiments/campus/fixtures/textures/
 *   world/derived/**  <- assets/world/ (excluding nested mount dirs such as campus/)
 */
const DEFAULT_MOUNTS = [
  { urlPrefix: 'world/campus', sourceRel: 'assets/world/campus' },
  { urlPrefix: 'world/textures', sourceRel: 'experiments/campus/fixtures/textures' },
  { urlPrefix: 'world/derived', sourceRel: 'assets/world' },
];

const IGNORED_FILES = new Set(['.gitkeep', '.gitattributes']);

const MIME_TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.i16': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.gz': 'application/gzip',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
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

function isInsideDir(candidate, dir) {
  const rel = path.relative(dir, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function findNestedMountDirs(sourceDir, allSourceDirs) {
  return allSourceDirs.filter(
    (other) => other !== sourceDir && isInsideDir(other, sourceDir),
  );
}

const gzipCache = new Map();

function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''));
}

/** Serves a world file; raw binary terrain is gzip-encoded on the wire like the JSON assets. */
function sendWorldFile(req, res, fullPath, stat) {
  res.statusCode = 200;
  res.setHeader('Content-Type', getMimeType(fullPath));
  res.setHeader('Cache-Control', 'no-cache');
  const ext = path.extname(fullPath).toLowerCase();
  if (ext === '.bin' && acceptsGzip(req)) {
    const cached = gzipCache.get(fullPath);
    const body = cached && cached.mtimeMs === stat.mtimeMs
      ? cached.body
      : (() => {
          const compressed = zlib.gzipSync(fs.readFileSync(fullPath), { level: 6 });
          gzipCache.set(fullPath, { mtimeMs: stat.mtimeMs, body: compressed });
          return compressed;
        })();
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Length', String(body.length));
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  res.setHeader('Content-Length', String(stat.size));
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
}

function copyTreeByteForByte(srcDir, dstDir, excludedDirs = []) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_FILES.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    if (excludedDirs.some((ex) => isInsideDir(srcPath, ex))) continue;
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeByteForByte(srcPath, dstPath, excludedDirs);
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
      const allSourceDirs = mounts.map((m) => path.resolve(rootDir, m.sourceRel));
      const resolvedMounts = mounts.map((m) => {
        const sourceDir = path.resolve(rootDir, m.sourceRel);
        return {
          prefix: `/${m.urlPrefix.replace(/^\/+|\/+$/g, '')}/`,
          sourceDir,
          excludedDirs: findNestedMountDirs(sourceDir, allSourceDirs),
        };
      });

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
        if (!isSafeRelativePath(relPath) || IGNORED_FILES.has(path.basename(relPath))) {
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
        if (mount.excludedDirs.some((ex) => isInsideDir(fullPath, ex))) {
          res.statusCode = 404;
          res.end('Not Found');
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

        sendWorldFile(req, res, fullPath, stat);
      });
    },

    configurePreviewServer(server) {
      const previewOutDir = path.resolve(rootDir, 'dist');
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
          next();
          return;
        }
        const lowerPath = decodedPath.toLowerCase();
        // Packed terrain and precompressed models are served byte-for-byte, so the
        // session cache keeps the compressed bytes and the loader unpacks them on demand.
        if (!decodedPath.startsWith('/world/') || !(lowerPath.endsWith('.bin') || lowerPath.endsWith('.gz'))) {
          next();
          return;
        }
        const relPath = decodedPath.slice(1);
        if (!isSafeRelativePath(relPath)) {
          next();
          return;
        }
        const fullPath = path.resolve(previewOutDir, relPath);
        if (!isInsideDir(fullPath, previewOutDir)) {
          next();
          return;
        }
        let stat;
        try {
          stat = fs.statSync(fullPath);
        } catch {
          next();
          return;
        }
        if (!stat.isFile()) {
          next();
          return;
        }
        sendWorldFile(req, res, fullPath, stat);
      });
    },

    // Bundle the complete MIT notice distributed with the exact installed dependency.
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'THREE-LICENSE.txt',
        source: fs.readFileSync(path.resolve(rootDir, 'node_modules/three/LICENSE')),
      });
    },

    writeBundle() {
      const allSourceDirs = mounts.map((m) => path.resolve(rootDir, m.sourceRel));
      for (const m of mounts) {
        const srcDir = path.resolve(rootDir, m.sourceRel);
        const dstDir = path.resolve(outDir, m.urlPrefix);
        const excludedDirs = findNestedMountDirs(srcDir, allSourceDirs);
        copyTreeByteForByte(srcDir, dstDir, excludedDirs);
      }
    },
  };
}

export default worldAssetsPlugin;
