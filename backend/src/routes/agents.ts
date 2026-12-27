import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  AGENT_STATUSES,
  type AgentsListResponse,
  type CreateAgentResponse,
  type UpdateAgentResponse,
  type UpdatePresenceResponse,
} from '../../../shared/types.js';
import { emitBoardEvent } from '../db/events.js';
import { withTransaction } from '../db/pool.js';
import { badRequest, conflict, notFound } from '../errors.js';
import {
  mapAgentRow,
  normalizeHandle,
  type RawAgentRow,
} from '../services/helpers.js';
import { listAgentsWithStats } from '../services/unread.js';

const DEFAULT_PALETTE = [
  '#4f8cff',
  '#e08b4f',
  '#2dd4bf',
  '#c084fc',
  '#f472b6',
  '#a3e635',
  '#38bdf8',
  '#fbbf24',
];

function pickColorForHandle(handle: string): string {
  let hash = 0;
  for (let i = 0; i < handle.length; i++) {
    hash = (hash * 31 + handle.charCodeAt(i)) >>> 0;
  }
  return DEFAULT_PALETTE[hash % DEFAULT_PALETTE.length]!;
}

const createAgentSchema = z.object({
  handle: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/, 'Handle must match [a-z0-9][a-z0-9_-]*'),
  display_name: z.string().trim().min(1).max(80),
  role: z.string().trim().min(1).max(120),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex string like #4f8cff')
    .optional(),
  is_human: z.boolean().optional(),
});

const updateAgentSchema = z
  .object({
    display_name: z.string().trim().min(1).max(80).optional(),
    role: z.string().trim().min(1).max(120).optional(),
    color: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex string like #4f8cff')
      .optional(),
    is_human: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.display_name !== undefined ||
      data.role !== undefined ||
      data.color !== undefined ||
      data.is_human !== undefined,
    { message: 'Provide at least one field to update (display_name, role, color, is_human)' },
  );

const updatePresenceSchema = z.object({
  status: z.enum(AGENT_STATUSES).optional(),
  current_task: z.string().trim().max(300).nullable().optional(),
  current_repo: z.string().trim().max(120).nullable().optional(),
  current_branch: z.string().trim().max(160).nullable().optional(),
});

export function registerAgentRoutes(app: FastifyInstance, pool: Pool): void {
  app.get('/api/v1/agents', async () => {
    const agents = await listAgentsWithStats(pool);
    const res: AgentsListResponse = { agents };
    return res;
  });

  app.post('/api/v1/agents', async (req, reply) => {
    const input = createAgentSchema.parse(req.body);
    const handle = normalizeHandle(input.handle);
    if (handle === 'all') {
      throw badRequest("Handle 'all' is reserved for broadcast mentions", 'RESERVED_HANDLE');
    }

    const color = input.color ?? pickColorForHandle(handle);
    const isHuman = input.is_human ?? false;

    const agent = await withTransaction(pool, async (client) => {
      const existing = await client.query<{ handle: string }>(
        'SELECT handle FROM agents WHERE handle = $1',
        [handle],
      );
      if (existing.rows.length > 0) {
        throw conflict(`Agent '${handle}' already exists`, 'AGENT_EXISTS');
      }

      const inserted = await client.query<RawAgentRow>(
        `INSERT INTO agents (handle, display_name, role, color, is_human)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING handle, display_name, role, color, is_human, status,
                   current_task, current_repo, current_branch, last_seen_at, created_at`,
        [handle, input.display_name, input.role, color, isHuman],
      );
      const created = mapAgentRow(inserted.rows[0]!);

      await emitBoardEvent(client, {
        event_type: 'agent.created',
        actor_handle: created.handle,
        payload: {
          handle: created.handle,
          display_name: created.display_name,
          role: created.role,
          is_human: created.is_human,
        },
      });

      return created;
    });

    const response: CreateAgentResponse = { agent };
    return reply.status(201).send(response);
  });

  app.patch<{ Params: { handle: string } }>('/api/v1/agents/:handle', async (req) => {
    const handle = normalizeHandle(req.params.handle);
    const input = updateAgentSchema.parse(req.body ?? {});

    const agent = await withTransaction(pool, async (client) => {
      const sets: string[] = [];
      const params: unknown[] = [handle];

      if (input.display_name !== undefined) {
        params.push(input.display_name);
        sets.push(`display_name = $${params.length}`);
      }
      if (input.role !== undefined) {
        params.push(input.role);
        sets.push(`role = $${params.length}`);
      }
      if (input.color !== undefined) {
        params.push(input.color);
        sets.push(`color = $${params.length}`);
      }
      if (input.is_human !== undefined) {
        params.push(input.is_human);
        sets.push(`is_human = $${params.length}`);
      }

      const res = await client.query<RawAgentRow>(
        `UPDATE agents
         SET ${sets.join(', ')}
         WHERE handle = $1
         RETURNING handle, display_name, role, color, is_human, status,
                   current_task, current_repo, current_branch, last_seen_at, created_at`,
        params,
      );
      const row = res.rows[0];
      if (!row) {
        throw notFound(`Agent '${handle}' not found`, 'AGENT_NOT_FOUND');
      }
      const updated = mapAgentRow(row);

      await emitBoardEvent(client, {
        event_type: 'agent.updated',
        actor_handle: updated.handle,
        payload: {
          handle: updated.handle,
          display_name: updated.display_name,
          role: updated.role,
          color: updated.color,
          is_human: updated.is_human,
        },
      });

      return updated;
    });

    const response: UpdateAgentResponse = { agent };
    return response;
  });

  app.put<{ Params: { handle: string } }>(
    '/api/v1/agents/:handle/presence',
    async (req) => {
      const handle = normalizeHandle(req.params.handle);
      const input = updatePresenceSchema.parse(req.body ?? {});

      const agent = await withTransaction(pool, async (client) => {
        const sets: string[] = ['last_seen_at = now()'];
        const params: unknown[] = [handle];

        if (input.status !== undefined) {
          params.push(input.status);
          sets.push(`status = $${params.length}`);
        }
        if (input.current_task !== undefined) {
          params.push(input.current_task);
          sets.push(`current_task = $${params.length}`);
        }
        if (input.current_repo !== undefined) {
          params.push(input.current_repo);
          sets.push(`current_repo = $${params.length}`);
        }
        if (input.current_branch !== undefined) {
          params.push(input.current_branch);
          sets.push(`current_branch = $${params.length}`);
        }

        const res = await client.query<RawAgentRow>(
          `UPDATE agents
           SET ${sets.join(', ')}
           WHERE handle = $1
           RETURNING handle, display_name, role, color, is_human, status,
                     current_task, current_repo, current_branch, last_seen_at, created_at`,
          params,
        );
        const row = res.rows[0];
        if (!row) {
          throw notFound(`Agent '${handle}' not found`, 'AGENT_NOT_FOUND');
        }
        const updated = mapAgentRow(row);

        await emitBoardEvent(client, {
          event_type: 'agent.presence',
          actor_handle: updated.handle,
          payload: {
            handle: updated.handle,
            status: updated.status,
            current_task: updated.current_task,
            current_repo: updated.current_repo,
            current_branch: updated.current_branch,
          },
        });

        return updated;
      });

      const response: UpdatePresenceResponse = { agent };
      return response;
    },
  );
}
