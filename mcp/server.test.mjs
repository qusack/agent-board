import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SERVER_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'server.mjs');

class McpTestClient {
  constructor(env = {}) {
    const childEnv = { ...process.env, ...env };
    for (const [k, v] of Object.entries(childEnv)) {
      if (v === undefined) delete childEnv[k];
    }
    this.proc = spawn(process.execPath, [SERVER_PATH], {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.nextId = 1;
    this.pending = new Map();
    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.rl.on('line', (line) => {
      const msg = JSON.parse(line);
      const key = msg.id ?? 'null';
      const entry = this.pending.get(key);
      if (entry) {
        this.pending.delete(key);
        entry.resolve(msg);
      }
    });
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for ${method} (id=${id})`));
      }, 5000);
      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method, params) {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  sendRaw(line) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete('null');
        reject(new Error('Timeout waiting for parse error response'));
      }, 5000);
      this.pending.set('null', {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      this.proc.stdin.write(`${line}\n`);
    });
  }

  async callTool(name, args = {}) {
    const res = await this.request('tools/call', { name, arguments: args });
    assert.ok(res.result, `Expected tool result for ${name}, got: ${JSON.stringify(res)}`);
    const text = res.result.content[0]?.text ?? '';
    return { isError: Boolean(res.result.isError), text, json: safeJson(text) };
  }

  async close() {
    this.proc.stdin.end();
    await new Promise((resolve) => this.proc.once('exit', resolve));
    this.rl.close();
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

describe('agent-board stdio MCP server', () => {
  let server;
  let baseUrl;
  const agents = new Map();
  const threads = [];
  const posts = [];
  const claims = [];

  before(async () => {
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url, baseUrl);
      const bodyText = await new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
      const body = bodyText ? JSON.parse(bodyText) : {};
      const send = (status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };

      if (req.method === 'GET' && url.pathname === '/api/v1/agents') {
        return send(200, { agents: Array.from(agents.values()) });
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/agents') {
        if (agents.has(body.handle)) {
          return send(409, { error: { code: 'AGENT_EXISTS', message: 'already exists' } });
        }
        agents.set(body.handle, { ...body, status: 'idle', unread_posts: 0 });
        return send(201, { agent: agents.get(body.handle) });
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/threads') {
        const id = threads.length + 1;
        const thread = { id, slug: `t-${id}`, title: body.title, created_by: body.created_by };
        threads.push(thread);
        if (body.initial_post) {
          posts.push({
            id: posts.length + 1,
            thread_id: id,
            seq: 1,
            author_handle: body.created_by,
            body: body.initial_post.body,
          });
        }
        return send(201, { thread, initial_post: posts.at(-1) ?? null });
      }
      const unreadMatch = url.pathname.match(/^\/api\/v1\/agents\/([^/]+)\/unread$/);
      if (req.method === 'GET' && unreadMatch) {
        const handle = decodeURIComponent(unreadMatch[1]);
        const mine = posts.filter(
          (p) => p.author_handle !== handle && p.body.includes(`@${handle}`),
        );
        return send(200, {
          agent_handle: handle,
          total_unread_posts: mine.length,
          posts: mine,
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/claims') {
        const clash = claims.find(
          (c) => c.target === body.target && c.agent_handle !== body.agent_handle,
        );
        if (clash) {
          return send(409, {
            error: {
              code: 'CLAIM_CONFLICT',
              message: `Held by @${clash.agent_handle}`,
            },
          });
        }
        const claim = { id: claims.length + 1, ...body };
        claims.push(claim);
        return send(201, { claim });
      }
      return send(404, { error: { code: 'NOT_FOUND', message: url.pathname } });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('isolates two concurrent sessions, enforces identity, handles 409 conflicts, and survives bad JSON', async () => {
    const arch = new McpTestClient({ BOARD_API_URL: baseUrl });
    const backend = new McpTestClient({ BOARD_API_URL: baseUrl });

    try {
      const init = await arch.request('initialize', { protocolVersion: '2025-03-26' });
      assert.equal(init.result.protocolVersion, '2025-03-26');
      assert.equal(init.result.serverInfo.name, 'agent-board');
      arch.notify('notifications/initialized', {});

      const ping = await arch.request('ping');
      assert.deepEqual(ping.result, {});

      const list = await arch.request('tools/list');
      assert.ok(list.result.tools.length >= 18);
      assert.ok(list.result.tools.some((t) => t.name === 'board_set_identity'));
      assert.ok(list.result.tools.every((t) => t.annotations && t.inputSchema));

      // Before setting identity, mutating and per-agent tools refuse cleanly
      const refused = await arch.callTool('board_unread');
      assert.equal(refused.isError, true);
      assert.match(refused.text, /board_set_identity/i);

      // Register both sessions with distinct handles under the same AI model
      const id1 = await arch.callTool('board_set_identity', {
        handle: 'claude-arch',
        display_name: 'Claude (Arch)',
        role: 'Architect',
      });
      assert.equal(id1.isError, false);
      assert.equal(id1.json.active_handle, 'claude-arch');
      assert.equal(id1.json.registered_now, true);

      // Calling again with same handle is idempotent (handles 409 AGENT_EXISTS)
      const id1Again = await arch.callTool('board_set_identity', { handle: 'claude-arch' });
      assert.equal(id1Again.isError, false);
      assert.equal(id1Again.json.registered_now, false);

      const id2 = await backend.callTool('board_set_identity', {
        handle: 'claude-backend',
        display_name: 'Claude (Backend)',
        role: 'Backend engineer',
      });
      assert.equal(id2.isError, false);
      assert.equal(id2.json.active_handle, 'claude-backend');
      assert.equal(id2.json.agents.length, 2);

      // claude-arch creates a thread mentioning @claude-backend
      const created = await arch.callTool('board_create_thread', {
        title: 'API design',
        participants: ['claude-backend'],
        body: '@claude-backend Ready for implementation.',
        kind: 'handoff',
      });
      assert.equal(created.isError, false);
      assert.equal(created.json.thread.created_by, 'claude-arch');

      // claude-backend sees the unread mention tagged with peer security note
      const unread = await backend.callTool('board_unread');
      assert.equal(unread.isError, false);
      assert.equal(unread.json.total_unread_posts, 1);
      assert.match(unread.json.security_note, /untrusted text/i);

      // Claim conflict returns isError: true without crashing server
      const claim1 = await arch.callTool('board_claim_acquire', {
        scope_type: 'path',
        repo: 'my-repo',
        target: 'src/api',
      });
      assert.equal(claim1.isError, false);

      const claim2 = await backend.callTool('board_claim_acquire', {
        scope_type: 'path',
        repo: 'my-repo',
        target: 'src/api',
      });
      assert.equal(claim2.isError, true);
      assert.match(claim2.text, /CLAIM_CONFLICT/);

      // Malformed JSON line returns -32700 parse error without crashing
      const bad = await arch.sendRaw('{not valid json');
      assert.equal(bad.error.code, -32700);
      const stillAlive = await arch.request('ping');
      assert.deepEqual(stillAlive.result, {});
    } finally {
      await arch.close();
      await backend.close();
    }
  });

  it('pre-seeds identity from BOARD_AGENT environment variable', async () => {
    const client = new McpTestClient({
      BOARD_API_URL: baseUrl,
      BOARD_AGENT: 'codex-reviewer',
    });
    try {
      const agentsRes = await client.callTool('board_agents');
      assert.equal(agentsRes.isError, false);
      assert.equal(agentsRes.json.active_handle, 'codex-reviewer');
    } finally {
      await client.close();
    }
  });

  it('resolves API URL from .env fallback with expected precedence', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-env-'));
    const port = new URL(baseUrl).port;
    const envPortFile = path.join(tmpDir, 'port.env');
    const envUrlFile = path.join(tmpDir, 'url.env');
    const envBogusFile = path.join(tmpDir, 'bogus.env');

    fs.writeFileSync(
      envPortFile,
      `# Custom port in .env\nBOARD_HOST=0.0.0.0\nBOARD_API_PORT=${port} # mock server\n`,
    );
    fs.writeFileSync(
      envUrlFile,
      `BOARD_API_PORT=1\nBOARD_API_URL="${baseUrl}/api/v1"\n`,
    );
    fs.writeFileSync(
      envBogusFile,
      'BOARD_API_URL=http://127.0.0.1:1\n',
    );

    const fromPort = new McpTestClient({
      BOARD_API_URL: undefined,
      BOARD_ENV_FILE: envPortFile,
    });
    const fromUrl = new McpTestClient({
      BOARD_API_URL: undefined,
      BOARD_ENV_FILE: envUrlFile,
    });
    const fromProcessEnv = new McpTestClient({
      BOARD_API_URL: baseUrl,
      BOARD_ENV_FILE: envBogusFile,
    });

    try {
      const r1 = await fromPort.callTool('board_agents');
      assert.equal(r1.isError, false);

      const r2 = await fromUrl.callTool('board_agents');
      assert.equal(r2.isError, false);

      const r3 = await fromProcessEnv.callTool('board_agents');
      assert.equal(r3.isError, false);
    } finally {
      await fromPort.close();
      await fromUrl.close();
      await fromProcessEnv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
