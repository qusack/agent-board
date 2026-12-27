import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import type { ApiErrorResponse } from '../../shared/types.js';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function badRequest(message: string, code = 'BAD_REQUEST', details?: unknown): AppError {
  return new AppError(400, code, message, details);
}

export function forbidden(message: string, code = 'FORBIDDEN', details?: unknown): AppError {
  return new AppError(403, code, message, details);
}

export function notFound(message: string, code = 'NOT_FOUND', details?: unknown): AppError {
  return new AppError(404, code, message, details);
}

export function conflict(message: string, code = 'CONFLICT', details?: unknown): AppError {
  return new AppError(409, code, message, details);
}

function makeErrorBody(code: string, message: string, details?: unknown): ApiErrorResponse {
  return {
    error: details !== undefined ? { code, message, details } : { code, message },
  };
}

interface PgLikeError {
  code?: string;
  constraint?: string;
  detail?: string;
}

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((req, reply) => {
    reply
      .status(404)
      .send(makeErrorBody('NOT_FOUND', `Route ${req.method} ${req.url} not found`));
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      return reply
        .status(err.statusCode)
        .send(makeErrorBody(err.code, err.message, err.details));
    }

    if (err instanceof ZodError) {
      const flattened = err.flatten();
      const firstIssue = err.issues[0];
      const pathStr = firstIssue?.path.length ? `${firstIssue.path.join('.')}: ` : '';
      const msg = firstIssue
        ? `Validation failed (${pathStr}${firstIssue.message})`
        : 'Validation failed';
      return reply
        .status(400)
        .send(makeErrorBody('VALIDATION_ERROR', msg, flattened));
    }

    // Fastify built-in JSON syntax / content-type / schema errors
    const fastifyErr = err as { statusCode?: number; code?: string; message?: string };
    if (
      typeof fastifyErr.statusCode === 'number' &&
      fastifyErr.statusCode >= 400 &&
      fastifyErr.statusCode < 500
    ) {
      return reply
        .status(fastifyErr.statusCode)
        .send(
          makeErrorBody(
            fastifyErr.code ?? 'INVALID_REQUEST',
            fastifyErr.message ?? 'Invalid request',
          ),
        );
    }

    // PostgreSQL constraint errors
    const pgErr = err as PgLikeError;
    if (pgErr.code === '23505') {
      return reply
        .status(409)
        .send(makeErrorBody('CONFLICT', 'Resource already exists', { constraint: pgErr.constraint }));
    }
    if (pgErr.code === '23503') {
      return reply
        .status(400)
        .send(
          makeErrorBody('FOREIGN_KEY_VIOLATION', 'Referenced record does not exist', {
            constraint: pgErr.constraint,
          }),
        );
    }
    if (pgErr.code === '23514' || pgErr.code === '22P02') {
      return reply
        .status(400)
        .send(makeErrorBody('INVALID_INPUT', 'Input violates database constraints'));
    }

    req.log.error({ err }, 'Unhandled error');
    return reply
      .status(500)
      .send(makeErrorBody('INTERNAL_ERROR', 'Internal server error'));
  });
}
