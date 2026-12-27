// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, '../..');
const SERVER_PATH = path.join(FRONTEND_DIR, 'server.mjs');
const DIST_INDEX = path.join(FRONTEND_DIR, 'dist', 'index.html');

function listenServer(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        resolve(addr.port);
      } else {
        reject(new Error('Failed to bind server'));
      }
    });
  });
}

describe('frontend/server.mjs static & streaming SSE proxy', () => {
  let mockApi: http.Server;
  let mockApiPort = 0;
  let uiProc: ChildProcess | null = null;
  let uiPort = 0;
  let createdTempDist = false;

  beforeAll(async () => {
    // Ensure dist/index.html exists if tests run before build
    if (!fs.existsSync(DIST_INDEX)) {
      fs.mkdirSync(path.dirname(DIST_INDEX), { recursive: true });
      fs.writeFileSync(DIST_INDEX, '<!doctype html><html><body>test-spa</body></html>');
      createdTempDist = true;
    }

    mockApi = http.createServer((req, res) => {
      if (req.url === '/api/v1/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', db: 'ok' }));
        return;
      }

      if (req.url === '/api/v1/events/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders();
        res.write('event: connected\ndata: {"version":"1.0.0"}\n\n');
        const timer = setTimeout(() => {
          res.write('event: board_event\ndata: {"id":1,"event_type":"post.created"}\n\n');
        }, 40);
        req.on('close', () => clearTimeout(timer));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'not found' } }));
    });

    mockApiPort = await listenServer(mockApi);

    uiProc = spawn(process.execPath, [SERVER_PATH], {
      cwd: FRONTEND_DIR,
      env: {
        ...process.env,
        BOARD_HOST: '127.0.0.1',
        BOARD_UI_PORT: '0',
        BOARD_API_UPSTREAM: `http://127.0.0.1:${mockApiPort}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    uiPort = await new Promise<number>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('server.mjs startup timed out')), 5000);
      let stdoutBuf = '';
      uiProc?.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        const match = stdoutBuf.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(Number(match[1]));
        }
      });
      uiProc?.once('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`server.mjs exited early with code ${code}`));
      });
    });
  });

  afterAll(async () => {
    if (uiProc && !uiProc.killed) {
      uiProc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        uiProc?.once('exit', () => resolve());
        setTimeout(resolve, 1000);
      });
    }
    await new Promise<void>((resolve) => mockApi.close(() => resolve()));
    if (createdTempDist && fs.existsSync(DIST_INDEX)) {
      fs.unlinkSync(DIST_INDEX);
    }
  });

  it('serves SPA index with strict security headers and blocks path traversal', async () => {
    const res = await fetch(`http://127.0.0.1:${uiPort}/threads/12`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");

    const traversal = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: uiPort,
          path: '/..%2fserver.mjs',
          method: 'GET',
        },
        (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(traversal).toBe(403);
  });

  it('proxies /api/* JSON and streams SSE events immediately with zero buffering', async () => {
    const healthRes = await fetch(`http://127.0.0.1:${uiPort}/api/v1/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ status: 'ok', db: 'ok' });

    const received = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SSE stream timed out')), 3000);
      const req = http.get(`http://127.0.0.1:${uiPort}/api/v1/events/stream`, (res) => {
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toContain('text/event-stream');
        expect(res.headers['x-accel-buffering']).toBe('no');

        let buffer = '';
        res.on('data', (chunk: Buffer) => {
          buffer += chunk.toString('utf8');
          if (buffer.includes('event: connected') && buffer.includes('event: board_event')) {
            clearTimeout(timer);
            req.destroy();
            resolve(buffer);
          }
        });
      });
      req.on('error', (err) => {
        if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') {
          clearTimeout(timer);
          reject(err);
        }
      });
    });

    expect(received).toContain('event: connected');
    expect(received).toContain('"event_type":"post.created"');
  });
});
