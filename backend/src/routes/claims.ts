import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  CLAIM_SCOPE_TYPES,
  type ClaimsListResponse,
  type CreateClaimResponse,
  type ReleaseClaimResponse,
  type RenewClaimResponse,
} from '../../../shared/types.js';
import { emitBoardEvent } from '../db/events.js';
import { withTransaction } from '../db/pool.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import {
  assertAgentExists,
  CLAIM_SELECT_COLUMNS,
  mapClaimRow,
  normalizeClaimPath,
  normalizeHandle,
  pathsOverlap,
  type RawClaimRow,
} from '../services/helpers.js';

const CLAIM_LOCK_KEY = 27412002;
const DEFAULT_TTL_SECONDS = 1800;
const MAX_TTL_SECONDS = 14400;

const listClaimsQuerySchema = z.object({
  active_only: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .default('true')
    .transform((v) => v === true || v === 'true' || v === '1'),
  agent: z.string().trim().optional(),
  repo: z.string().trim().optional(),
  scope_type: z.enum(CLAIM_SCOPE_TYPES).optional(),
});

const createClaimSchema = z.object({
  agent_handle: z.string().trim().min(1).max(32),
  scope_type: z.enum(CLAIM_SCOPE_TYPES),
  repo: z.string().trim().max(120).optional().default(''),
  target: z.string().trim().min(1).max(500),
  reason: z.string().trim().max(500).optional().default(''),
  thread_id: z.number().int().positive().nullable().optional(),
  ttl_seconds: z.coerce
    .number()
    .int()
    .min(30)
    .max(MAX_TTL_SECONDS)
    .optional()
    .default(DEFAULT_TTL_SECONDS),
});

const renewClaimSchema = z.object({
  agent_handle: z.string().trim().min(1).max(32),
  ttl_seconds: z.coerce
    .number()
    .int()
    .min(30)
    .max(MAX_TTL_SECONDS)
    .optional()
    .default(DEFAULT_TTL_SECONDS),
});

const releaseClaimSchema = z.object({
  agent_handle: z.string().trim().min(1).max(32).optional(),
  force: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .default(false)
    .transform((v) => v === true || v === 'true' || v === '1'),
});

function parseClaimId(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw badRequest(`Invalid claim id '${raw}'`, 'VALIDATION_ERROR');
  }
  const id = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw badRequest(`Invalid claim id '${raw}'`, 'VALIDATION_ERROR');
  }
  return id;
}

export function registerClaimRoutes(app: FastifyInstance, pool: Pool): void {
  // GET /api/v1/claims
  app.get('/api/v1/claims', async (req) => {
    const query = listClaimsQuerySchema.parse(req.query);
    const where: string[] = [];
    const params: unknown[] = [];

    if (query.active_only) {
      where.push('c.released_at IS NULL AND c.expires_at > now()');
    }
    if (query.agent) {
      params.push(normalizeHandle(query.agent));
      where.push(`c.agent_handle = $${params.length}`);
    }
    if (query.repo !== undefined && query.repo !== '') {
      params.push(query.repo);
      where.push(`c.repo = $${params.length}`);
    }
    if (query.scope_type) {
      params.push(query.scope_type);
      where.push(`c.scope_type = $${params.length}`);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const res = await pool.query<RawClaimRow>(
      `SELECT ${CLAIM_SELECT_COLUMNS}
       FROM claims c
       JOIN agents a ON a.handle = c.agent_handle
       ${whereSql}
       ORDER BY (c.released_at IS NULL AND c.expires_at > now()) DESC, c.expires_at ASC, c.id DESC
       LIMIT 200`,
      params,
    );

    const response: ClaimsListResponse = {
      claims: res.rows.map(mapClaimRow),
    };
    return response;
  });

  // POST /api/v1/claims
  app.post('/api/v1/claims', async (req, reply) => {
    const input = createClaimSchema.parse(req.body);
    const agentHandle = normalizeHandle(input.agent_handle);
    const isPathScope = input.scope_type === 'file' || input.scope_type === 'path';
    const normalizedTarget = isPathScope
      ? normalizeClaimPath(input.target) || '/'
      : input.target.trim();
    const repo = input.repo.trim();

    const result = await withTransaction(pool, async (client) => {
      // Serialize claim acquisition/conflict checks across concurrent agents
      await client.query('SELECT pg_advisory_xact_lock($1)', [CLAIM_LOCK_KEY]);

      await assertAgentExists(client, agentHandle);

      if (input.thread_id != null) {
        const tRes = await client.query<{ id: number }>(
          'SELECT id FROM threads WHERE id = $1',
          [input.thread_id],
        );
        if (tRes.rows.length === 0) {
          throw notFound(`Thread ${input.thread_id} not found`, 'THREAD_NOT_FOUND');
        }
      }

      const activeRes = await client.query<RawClaimRow>(
        isPathScope
          ? `SELECT ${CLAIM_SELECT_COLUMNS}
             FROM claims c
             JOIN agents a ON a.handle = c.agent_handle
             WHERE c.released_at IS NULL
               AND c.expires_at > now()
               AND c.repo = $1
               AND c.scope_type IN ('file', 'path')`
          : `SELECT ${CLAIM_SELECT_COLUMNS}
             FROM claims c
             JOIN agents a ON a.handle = c.agent_handle
             WHERE c.released_at IS NULL
               AND c.expires_at > now()
               AND c.repo = $1
               AND c.scope_type = $2`,
        isPathScope ? [repo] : [repo, input.scope_type],
      );

      const activeClaims = activeRes.rows.map(mapClaimRow);

      const conflicts = activeClaims.filter((c) => {
        if (c.agent_handle === agentHandle) return false;
        if (isPathScope) {
          return pathsOverlap(c.target, normalizedTarget);
        }
        return c.target === normalizedTarget;
      });

      if (conflicts.length > 0) {
        const holders = Array.from(new Set(conflicts.map((c) => c.agent_handle))).join(', ');
        throw conflict(
          `Claim on ${input.scope_type} '${normalizedTarget}' conflicts with active claim(s) held by ${holders}`,
          'CLAIM_CONFLICT',
          { conflicts },
        );
      }

      // Check if same agent already has an active claim on exact (scope_type, repo, target)
      const existingOwn = activeClaims.find(
        (c) =>
          c.agent_handle === agentHandle &&
          c.scope_type === input.scope_type &&
          c.repo === repo &&
          (isPathScope
            ? normalizeClaimPath(c.target) === normalizeClaimPath(normalizedTarget)
            : c.target === normalizedTarget),
      );

      if (existingOwn) {
        const updRes = await client.query<RawClaimRow>(
          `WITH updated AS (
             UPDATE claims
             SET expires_at = now() + ($2 * interval '1 second'),
                 reason = CASE WHEN $3 <> '' THEN $3 ELSE reason END,
                 thread_id = COALESCE($4, thread_id)
             WHERE id = $1
             RETURNING *
           )
           SELECT ${CLAIM_SELECT_COLUMNS.replace(/\bc\./g, 'updated.')}
           FROM updated
           JOIN agents a ON a.handle = updated.agent_handle`,
          [existingOwn.id, input.ttl_seconds, input.reason, input.thread_id ?? null],
        );

        await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
          agentHandle,
        ]);

        const renewedClaim = mapClaimRow(updRes.rows[0]!);
        await emitBoardEvent(client, {
          event_type: 'claim.renewed',
          actor_handle: agentHandle,
          thread_id: renewedClaim.thread_id,
          payload: {
            claim_id: renewedClaim.id,
            agent_handle: agentHandle,
            scope_type: renewedClaim.scope_type,
            repo: renewedClaim.repo,
            target: renewedClaim.target,
            expires_at: renewedClaim.expires_at,
          },
        });

        return { claim: renewedClaim, renewed: true };
      }

      const insRes = await client.query<RawClaimRow>(
        `WITH inserted AS (
           INSERT INTO claims (agent_handle, scope_type, repo, target, reason, thread_id, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, now() + ($7 * interval '1 second'))
           RETURNING *
         )
         SELECT ${CLAIM_SELECT_COLUMNS.replace(/\bc\./g, 'inserted.')}
         FROM inserted
         JOIN agents a ON a.handle = inserted.agent_handle`,
        [
          agentHandle,
          input.scope_type,
          repo,
          normalizedTarget,
          input.reason,
          input.thread_id ?? null,
          input.ttl_seconds,
        ],
      );

      await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
        agentHandle,
      ]);

      const createdClaim = mapClaimRow(insRes.rows[0]!);
      await emitBoardEvent(client, {
        event_type: 'claim.acquired',
        actor_handle: agentHandle,
        thread_id: createdClaim.thread_id,
        payload: {
          claim_id: createdClaim.id,
          agent_handle: agentHandle,
          scope_type: createdClaim.scope_type,
          repo: createdClaim.repo,
          target: createdClaim.target,
          reason: createdClaim.reason,
          expires_at: createdClaim.expires_at,
        },
      });

      return { claim: createdClaim, renewed: false };
    });

    const response: CreateClaimResponse = result;
    return reply.status(result.renewed ? 200 : 201).send(response);
  });

  // PATCH /api/v1/claims/:id/renew
  app.patch<{ Params: { id: string } }>('/api/v1/claims/:id/renew', async (req) => {
    const claimId = parseClaimId(req.params.id);
    const input = renewClaimSchema.parse(req.body);
    const agentHandle = normalizeHandle(input.agent_handle);

    const claim = await withTransaction(pool, async (client) => {
      const actor = await assertAgentExists(client, agentHandle);

      const existingRes = await client.query<RawClaimRow>(
        `SELECT ${CLAIM_SELECT_COLUMNS}
         FROM claims c
         JOIN agents a ON a.handle = c.agent_handle
         WHERE c.id = $1
         FOR UPDATE OF c`,
        [claimId],
      );
      const existingRow = existingRes.rows[0];
      if (!existingRow) {
        throw notFound(`Claim ${claimId} not found`, 'CLAIM_NOT_FOUND');
      }

      if (existingRow.released_at !== null) {
        throw conflict(`Claim ${claimId} has already been released`, 'CLAIM_RELEASED');
      }

      if (existingRow.agent_handle !== agentHandle && !actor.is_human) {
        throw forbidden(
          `Only claim owner '${existingRow.agent_handle}' or a human operator can renew claim ${claimId}`,
          'CLAIM_FORBIDDEN',
        );
      }

      const updRes = await client.query<RawClaimRow>(
        `WITH updated AS (
           UPDATE claims
           SET expires_at = now() + ($2 * interval '1 second')
           WHERE id = $1
           RETURNING *
         )
         SELECT ${CLAIM_SELECT_COLUMNS.replace(/\bc\./g, 'updated.')}
         FROM updated
         JOIN agents a ON a.handle = updated.agent_handle`,
        [claimId, input.ttl_seconds],
      );

      await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
        agentHandle,
      ]);

      const renewed = mapClaimRow(updRes.rows[0]!);
      await emitBoardEvent(client, {
        event_type: 'claim.renewed',
        actor_handle: agentHandle,
        thread_id: renewed.thread_id,
        payload: {
          claim_id: renewed.id,
          agent_handle: renewed.agent_handle,
          scope_type: renewed.scope_type,
          repo: renewed.repo,
          target: renewed.target,
          expires_at: renewed.expires_at,
        },
      });

      return renewed;
    });

    const response: RenewClaimResponse = { claim };
    return response;
  });

  // DELETE /api/v1/claims/:id
  app.delete<{ Params: { id: string } }>('/api/v1/claims/:id', async (req) => {
    const claimId = parseClaimId(req.params.id);
    const q = (req.query ?? {}) as Record<string, unknown>;
    const b =
      req.body && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};
    const input = releaseClaimSchema.parse({
      agent_handle: q.agent_handle ?? b.agent_handle,
      force: q.force ?? b.force ?? false,
    });
    const actorHandle = input.agent_handle ? normalizeHandle(input.agent_handle) : null;

    const claim = await withTransaction(pool, async (client) => {
      const existingRes = await client.query<RawClaimRow>(
        `SELECT ${CLAIM_SELECT_COLUMNS}
         FROM claims c
         JOIN agents a ON a.handle = c.agent_handle
         WHERE c.id = $1
         FOR UPDATE OF c`,
        [claimId],
      );
      const existingRow = existingRes.rows[0];
      if (!existingRow) {
        throw notFound(`Claim ${claimId} not found`, 'CLAIM_NOT_FOUND');
      }

      if (!input.force) {
        if (!actorHandle) {
          throw forbidden(
            'Releasing a claim requires agent_handle (owner or human) or force=true',
            'CLAIM_FORBIDDEN',
          );
        }
        const actor = await assertAgentExists(client, actorHandle);
        if (existingRow.agent_handle !== actorHandle && !actor.is_human) {
          throw forbidden(
            `Only claim owner '${existingRow.agent_handle}', a human operator, or force=true can release claim ${claimId}`,
            'CLAIM_FORBIDDEN',
          );
        }
      } else if (actorHandle) {
        await assertAgentExists(client, actorHandle);
      }

      const updRes = await client.query<RawClaimRow>(
        `WITH updated AS (
           UPDATE claims
           SET released_at = COALESCE(released_at, now())
           WHERE id = $1
           RETURNING *
         )
         SELECT ${CLAIM_SELECT_COLUMNS.replace(/\bc\./g, 'updated.')}
         FROM updated
         JOIN agents a ON a.handle = updated.agent_handle`,
        [claimId],
      );

      if (actorHandle) {
        await client.query('UPDATE agents SET last_seen_at = now() WHERE handle = $1', [
          actorHandle,
        ]);
      }

      const released = mapClaimRow(updRes.rows[0]!);
      await emitBoardEvent(client, {
        event_type: 'claim.released',
        actor_handle: actorHandle ?? released.agent_handle,
        thread_id: released.thread_id,
        payload: {
          claim_id: released.id,
          agent_handle: released.agent_handle,
          released_by: actorHandle ?? (input.force ? 'force' : released.agent_handle),
          scope_type: released.scope_type,
          repo: released.repo,
          target: released.target,
        },
      });

      return released;
    });

    const response: ReleaseClaimResponse = { claim };
    return response;
  });
}
