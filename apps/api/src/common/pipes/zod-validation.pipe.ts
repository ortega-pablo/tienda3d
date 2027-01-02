import { BadRequestException, PipeTransform } from '@nestjs/common';
import { spanishErrorMap } from '@tienda3d/shared';
import { z, ZodError, ZodSchema } from 'zod';

/**
 * Zod habla castellano en toda la API (F27·21): los mensajes por defecto están
 * en inglés y el panel no los mostraba. Se instala acá, al cargar el pipe que
 * usan todos los controladores, para que valga también en los tests, que arman
 * la app sin `main.ts`. `customError` va antes que el idioma de zod y después
 * de los mensajes escritos en un schema o un check, y de los campos con
 * `fieldLabel`, que siguen ganando.
 */
z.config({ customError: spanishErrorMap });

class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodSchema<T>) {}

  transform(value: unknown): T {
    try {
      return this.schema.parse(value);
    } catch (err) {
      if (err instanceof ZodError) {
        throw new BadRequestException({
          message: 'Validación fallida',
          issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      throw err;
    }
  }
}

/**
 * Inline Zod validator usable as a pipe:
 *   @Body(ZodValidation(loginSchema)) body
 */
export const ZodValidation = <T>(schema: ZodSchema<T>): PipeTransform<unknown, T> =>
  new ZodValidationPipe(schema);
