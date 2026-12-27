import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, 'dist');
const INDEX_HTML = path.join(DIST_DIR, 'index.html');

function loadDotEnvIfPresent(envPath) {
  let text;
  try {
    text = fs.readFileSync(envPath, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trim();
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!key || process.env[key] !== undefined) continue;
    let value = line.slice(eqIdx + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    } else {
      const hashIdx = value.indexOf(' #');
      if (hashIdx >= 0) value = value.slice(0, hashIdx).trim();
    }
    process.env[key] = value;
  }
}

function connectHostFor(host) {
  const trimmed = (host || '').trim();
  return trimmed === '0.0.0.0' || trimmed === '::' || !trimmed ? '127.0.0.1' : trimmed;
}

loadDotEnvIfPresent(path.resolve(__dirname, '..', '.env'));

const HOST = process.env.BOARD_HOST || '127.0.0.1';
const UI_PORT = Number(process.env.BOARD_UI_PORT ?? '27411');

function resolveApiUpstream() {
  const raw =
    process.env.BOARD_API_UPSTREAM?.trim() || process.env.BOARD_API_URL?.trim();
  if (raw) {
    const parsed = new URL(raw);
    const isHttps = parsed.protocol === 'https:';
    const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
    const hostname = connectHostFor(parsed.hostname);
    const hostHeader = parsed.port ? `${hostname}:${port}` : hostname;
    return {
      origin: `${parsed.protocol}//${hostHeader}`,
      protocol: parsed.protocol,
      hostname,
      port,
      hostHeader,
      basePath: parsed.pathname.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, ''),
    };
  }
  const apiHost = connectHostFor(process.env.BOARD_API_HOST || process.env.BOARD_HOST);
  const apiPort = Number(process.env.BOARD_API_PORT ?? '27412');
  return {
    origin: `http://${apiHost}:${apiPort}`,
    protocol: 'http:',
    hostname: apiHost,
    port: apiPort,
    hostHeader: `${apiHost}:${apiPort}`,
    basePath: '',
  };
}

const API_UPSTREAM = resolveApiUpstream();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "connect-src 'self'",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

function isSafePath(candidatePath) {
  const resolved = path.resolve(candidatePath);
  return resolved === DIST_DIR || resolved.startsWith(`${DIST_DIR}${path.sep}`);
}

function sendJsonError(res, statusCode, code, message) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const payload = JSON.stringify({ error: { code, message } });
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function proxyApiRequest(req, res) {
  const headers = { ...req.headers };
  headers.host = API_UPSTREAM.hostHeader;
  // Avoid compressed SSE streams that could introduce buffering.
  if (req.url && req.url.includes('/events/stream')) {
    delete headers['accept-encoding'];
  }

  req.socket?.setNoDelay?.(true);
  res.socket?.setNoDelay?.(true);

  const transport = API_UPSTREAM.protocol === 'https:' ? https : http;
  const upstreamPath = `${API_UPSTREAM.basePath}${req.url || '/'}`;

  const proxyReq = transport.request(
    {
      hostname: API_UPSTREAM.hostname,
      port: API_UPSTREAM.port,
      path: upstreamPath,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      proxyRes.socket?.setNoDelay?.(true);

      const resHeaders = { ...proxyRes.headers };
      const contentType = String(resHeaders['content-type'] || '').toLowerCase();
      const isEventStream = contentType.includes('text/event-stream');

      if (isEventStream) {
        resHeaders['cache-control'] = 'no-cache, no-transform';
        resHeaders['x-accel-buffering'] = 'no';
        delete resHeaders['content-length'];
      }

      res.writeHead(proxyRes.statusCode || 502, resHeaders);
      res.flushHeaders();

      if (isEventStream) {
        proxyRes.on('data', (chunk) => {
          if (!res.writableEnded) {
            res.write(chunk);
          }
        });
        proxyRes.on('end', () => {
          if (!res.writableEnded) {
            res.end();
          }
        });
        proxyRes.on('error', () => {
          if (!res.writableEnded) {
            res.end();
          }
        });
      } else {
        proxyRes.pipe(res);
      }
    },
  );

  proxyReq.on('error', (err) => {
    const code = err?.code === 'ECONNREFUSED' ? 'API_UNAVAILABLE' : 'PROXY_ERROR';
    sendJsonError(
      res,
      502,
      code,
      `Unable to reach Agent Board API at ${API_UPSTREAM.origin}: ${err.message}`,
    );
  });

  // Clean up upstream request if the client disconnects before the response ends
  // (critical for SSE & long-poll; listen on `res`, never `req`, since `req` emits
  // `close` as soon as a bodyless GET finishes reading).
  res.on('close', () => {
    if (!res.writableEnded && !proxyReq.destroyed) {
      proxyReq.destroy();
    }
  });

  req.pipe(proxyReq);
}

function serveFile(res, filePath, method, isImmutableAsset) {
  fs.stat(filePath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      sendJsonError(res, 404, 'NOT_FOUND', 'File not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'Cache-Control': isImmutableAsset
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    };

    res.writeHead(200, headers);
    if (method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        sendJsonError(res, 500, 'READ_ERROR', 'Failed to read static asset');
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  });
}

function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET and HEAD are supported');
    return;
  }

  let pathname;
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    sendJsonError(res, 400, 'BAD_REQUEST', 'Malformed URL');
    return;
  }

  if (pathname === '/' || pathname === '') {
    if (!fs.existsSync(INDEX_HTML)) {
      sendJsonError(
        res,
        503,
        'FRONTEND_NOT_BUILT',
        'frontend/dist/index.html not found. Run npm run build first.',
      );
      return;
    }
    serveFile(res, INDEX_HTML, req.method, false);
    return;
  }

  const relative = pathname.replace(/^\/+/, '');
  const candidate = path.resolve(DIST_DIR, relative);

  if (!isSafePath(candidate)) {
    sendJsonError(res, 403, 'FORBIDDEN', 'Invalid path');
    return;
  }

  fs.stat(candidate, (err, stats) => {
    if (!err && stats.isFile()) {
      const isImmutable = pathname.startsWith('/assets/');
      serveFile(res, candidate, req.method, isImmutable);
      return;
    }

    // Do not SPA-fallback missing hashed assets or obvious file extensions under /assets
    if (pathname.startsWith('/assets/')) {
      sendJsonError(res, 404, 'NOT_FOUND', 'Asset not found');
      return;
    }

    if (!fs.existsSync(INDEX_HTML)) {
      sendJsonError(
        res,
        503,
        'FRONTEND_NOT_BUILT',
        'frontend/dist/index.html not found. Run npm run build first.',
      );
      return;
    }

    serveFile(res, INDEX_HTML, req.method, false);
  });
}

const server = http.createServer((req, res) => {
  const urlPath = req.url || '/';
  if (urlPath === '/api' || urlPath.startsWith('/api/')) {
    proxyApiRequest(req, res);
    return;
  }
  serveStatic(req, res);
});

// Keep long-lived SSE and long-poll connections alive cleanly.
server.requestTimeout = 0;
server.headersTimeout = 60_000;
server.keepAliveTimeout = 65_000;

server.listen(UI_PORT, HOST, () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : UI_PORT;
  console.log(
    `[agent-board-ui] listening on http://${HOST}:${actualPort} (proxying /api/* -> ${API_UPSTREAM.origin})`,
  );
});

function shutdown(signal) {
  console.log(`[agent-board-ui] received ${signal}, shutting down...`);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
