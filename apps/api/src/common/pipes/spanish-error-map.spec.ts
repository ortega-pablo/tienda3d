import { BadRequestException } from '@nestjs/common';
import { emailSchema, fieldLabel } from '@tienda3d/shared';
import { z } from 'zod';
import { ZodValidation } from './zod-validation.pipe';

interface Issue {
  path: string;
  message: string;
}

/**
 * F27·21: el pipe de validación instala `spanishErrorMap` de `@tienda3d/shared`
 * y los errores de zod salen en castellano; con `fieldLabel`, con el nombre del
 * campo. Se prueba por el pipe, que es por donde pasa cada pedido.
 */
describe('los errores de validación en castellano', () => {
  const schema = z
    .object({
      name: z.string(fieldLabel('el nombre')).min(1).max(160),
      type: z.nativeEnum({ WHOLESALE: 'WHOLESALE', STANDARD: 'STANDARD' }, fieldLabel('el tipo')),
      notes: z.string(fieldLabel('las notas')).max(2000).optional(),
      email: emailSchema.optional(),
      categoryId: z.string().min(1).optional(),
      code: z.string().length(4).optional(),
      isActive: z.boolean().optional(),
      qty: z.number().int().min(1).optional(),
      markupPct: z.number().min(0).max(1000).optional(),
      status: z.enum(['OPEN', 'CLOSED']).optional(),
      currentStock: z.undefined({ error: 'No se edita acá' }).optional(),
    })
    .strict();

  const valid = { name: 'Ana', type: 'WHOLESALE' };

  /** Lo que respondería la API: los `issues` del 400. */
  const issues = (body: object): Issue[] => {
    try {
      ZodValidation(schema).transform({ ...valid, ...body }, { type: 'body' });
    } catch (err) {
      if (err instanceof BadRequestException) {
        return (err.getResponse() as { issues: Issue[] }).issues;
      }
      throw err;
    }
    throw new Error('pasó la validación');
  };
  const message = (body: object) => issues(body).map((i) => i.message);

  describe('con el nombre del campo', () => {
    it('vacío, sin el dato o null pide que lo escriban', () => {
      expect(issues({ name: '' })).toEqual([{ path: 'name', message: 'Escribí el nombre' }]);
      expect(message({ name: undefined })).toEqual(['Escribí el nombre']);
      expect(message({ name: null })).toEqual(['Escribí el nombre']);
    });

    it('demasiado largo dice el máximo, con el verbo en plural si hace falta', () => {
      expect(message({ name: 'x'.repeat(161) })).toEqual([
        'El nombre puede tener hasta 160 caracteres',
      ]);
      expect(message({ notes: 'x'.repeat(2001) })).toEqual([
        'Las notas pueden tener hasta 2.000 caracteres',
      ]);
    });

    it('de otro tipo dice qué se espera', () => {
      expect(message({ name: 42 })).toEqual(['El nombre tiene que ser un texto']);
    });

    it('una opción que no existe, o que falta, se pide elegir', () => {
      expect(message({ type: 'RETAIL' })).toEqual(['Elegí una opción válida para el tipo']);
      expect(message({ type: undefined })).toEqual(['Elegí el tipo']);
    });
  });

  describe('sin el nombre del campo', () => {
    it.each([
      ['un texto vacío', { categoryId: '' }, 'Este dato no puede quedar vacío'],
      ['un largo exacto', { code: 'ab' }, 'Este dato tiene que tener 4 caracteres'],
      ['un booleano', { isActive: 'sí' }, 'Este dato tiene que ser sí o no'],
      ['un número con decimales', { qty: 1.5 }, 'Este dato tiene que ser un número entero'],
      ['un número chico', { qty: 0 }, 'Este dato tiene que ser 1 o más'],
      ['un número grande', { markupPct: 1001 }, 'Este dato tiene que ser 1.000 o menos'],
      ['una opción que no existe', { status: 'DONE' }, 'Elegí una opción válida'],
      ['un dato que sobra', { color: 'rojo' }, 'Sobra un dato: color'],
    ])('%s', (_caso, body, expected) => {
      expect(message(body)).toEqual([expected]);
    });
  });

  it('un mensaje escrito en el schema sigue ganando', () => {
    expect(message({ email: 'ana@gmail' })).toEqual(['Escribí un email válido']);
    expect(message({ currentStock: 3 })).toEqual(['No se edita acá']);
  });

  it('no queda ningún mensaje de zod en inglés', () => {
    const all = message({
      name: '',
      type: 'RETAIL',
      categoryId: '',
      isActive: 1,
      qty: 1.5,
      markupPct: -1,
      status: 'DONE',
    });
    expect(all).toHaveLength(7);
    for (const m of all) {
      expect(m).not.toMatch(/invalid|expected|received|too (small|big)|unrecognized|required/i);
    }
  });
});
