import { z } from 'zod';

export const idSchema = z.string().min(1);

/**
 * Un email que se escribe en el panel: el del login (F27·10), el del alta de un
 * usuario (F26·8) y el de un cliente, un proveedor o una cotización (F27·18).
 * Mal escrito, la API y el panel dicen lo mismo, en castellano; el mensaje de
 * zod por defecto es "Invalid email". El email de avisos de Ajustes de la
 * tienda, que puede quedar vacío, usa el mismo mensaje (F27·21).
 */
export const INVALID_EMAIL_MESSAGE = 'Escribí un email válido';
export const emailSchema = z.string().email(INVALID_EMAIL_MESSAGE);

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
});

export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
  path: z.string(),
  timestamp: z.string(),
});

/** Forma del envelope de error que emite la API (validación en runtime).
 *  El error tipado que lanzan los fetchers es la clase `ApiError` de ./errors. */
export type ApiErrorEnvelope = z.infer<typeof apiErrorSchema>;
export type Pagination = z.infer<typeof paginationSchema>;
