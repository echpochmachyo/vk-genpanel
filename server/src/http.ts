import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { z } from 'zod';
import { AppError } from './errors.js';

/** Валидирует тело запроса по zod-схеме и возвращает типизированные данные. */
export function parseBody<S extends z.ZodType>(schema: S, req: Request): z.infer<S> {
  const result = schema.safeParse(req.body ?? {});
  if (result.success) return result.data as z.infer<S>;

  const issue = result.error.issues[0];
  const field = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
  throw new AppError(400, 'VALIDATION_ERROR', `${field}${issue?.message || 'Некорректные данные запроса.'}`, {
    issues: result.error.issues.map((item) => ({ path: item.path.join('.'), message: item.message })),
  });
}

export function param(req: Request, name: string): string {
  const value = req.params[name];
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

/** Оборачивает async-обработчик, чтобы ошибки гарантированно попадали в error middleware. */
export function asyncRoute(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => handler(req, res, next))
      .catch(next);
  };
}
