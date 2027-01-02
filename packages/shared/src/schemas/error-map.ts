import { ZodIssueCode, ZodParsedType, type ZodErrorMap, type ZodIssueOptionalMessage } from 'zod';
import { countLabel } from '../count-label';
import { INVALID_EMAIL_MESSAGE } from './common';

/**
 * Los mensajes de validación en castellano (F27·21). Los de zod por defecto
 * están en inglés ("Required", "String must contain at most 160 character(s)")
 * y el panel los descartaba por eso: el aviso quedaba en un genérico que no
 * decía qué dato estaba mal.
 *
 * - `spanishErrorMap` es el mapa de la API entera: se instala una vez con
 *   `z.setErrorMap` (en `zod-validation.pipe.ts`) y habla de "este dato".
 * - `fieldLabel('el teléfono')` le pone nombre a un campo:
 *   `z.string(fieldLabel('el teléfono')).max(60)` responde "El teléfono puede
 *   tener hasta 60 caracteres". El nombre va con su artículo, y con "los" o
 *   "las" el verbo va en plural ("Las notas pueden tener…").
 *
 * Un mensaje escrito en el schema (`.email(INVALID_EMAIL_MESSAGE)`,
 * `.min(1, 'Escribí el nombre')`) gana sobre los dos: zod solo consulta los
 * mapas para los errores que no traen el suyo.
 */

interface Subject {
  /** Con mayúscula, para empezar la oración: "El nombre", "Este dato". */
  text: string;
  plural: boolean;
}

const subjectOf = (label?: string): Subject =>
  label
    ? { text: label.charAt(0).toUpperCase() + label.slice(1), plural: /^(los|las) /i.test(label) }
    : { text: 'Este dato', plural: false };

/** "tiene" o "tienen", "puede" o "pueden", según el sujeto. */
const conj = (s: Subject, one: string, many: string) => (s.plural ? many : one);

const NUMBER = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 6 });
const num = (n: number | bigint) => NUMBER.format(n);

const DATE = new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
const date = (n: number | bigint) => DATE.format(new Date(Number(n)));

const chars = (n: number | bigint) =>
  countLabel(Number(n), { one: 'carácter', other: 'caracteres' });
const elements = (n: number | bigint) =>
  countLabel(Number(n), { one: 'elemento', other: 'elementos' });

/** Cómo se dice cada tipo que espera zod ("tiene que ser un número entero"). */
const KIND: Partial<Record<string, string>> = {
  [ZodParsedType.string]: 'un texto',
  [ZodParsedType.number]: 'un número',
  [ZodParsedType.integer]: 'un número entero',
  [ZodParsedType.float]: 'un número',
  [ZodParsedType.bigint]: 'un número entero',
  [ZodParsedType.boolean]: 'sí o no',
  [ZodParsedType.date]: 'una fecha',
  [ZodParsedType.array]: 'una lista',
};

/** Lo que se escribe se pide con "Escribí"; lo que se elige de una lista, con "Elegí". */
const WRITTEN = new Set<string>([
  ZodParsedType.string,
  ZodParsedType.number,
  ZodParsedType.integer,
  ZodParsedType.float,
  ZodParsedType.bigint,
  ZodParsedType.date,
]);
const KNOWN_TYPES = new Set<string>(Object.values(ZodParsedType));

/**
 * El mensaje en castellano de un error de zod, con el nombre del campo si lo
 * tiene. `undefined` si el error es de un tipo que no se traduce: queda el de zod.
 */
export function spanishIssueMessage(
  issue: ZodIssueOptionalMessage,
  label?: string,
): string | undefined {
  const s = subjectOf(label);
  const forField = label ? ` para ${label}` : '';
  const review = label ? `Revisá ${label}` : 'Revisá este dato';
  const mustBe = (what: string) => `${s.text} ${conj(s, 'tiene', 'tienen')} que ser ${what}`;
  const mustHave = (what: string) => `${s.text} ${conj(s, 'tiene', 'tienen')} que tener ${what}`;
  const canHave = (what: string) => `${s.text} ${conj(s, 'puede', 'pueden')} tener hasta ${what}`;
  const badFormat = `${s.text} no ${conj(s, 'tiene', 'tienen')} un formato válido`;

  switch (issue.code) {
    case ZodIssueCode.invalid_type: {
      // Sin el dato (o con null donde no se acepta): se pide que lo completen.
      if (issue.received === ZodParsedType.undefined || issue.received === ZodParsedType.null) {
        if (!label) return 'Falta completar este dato';
        if (WRITTEN.has(issue.expected)) return `Escribí ${label}`;
        return KNOWN_TYPES.has(issue.expected) ? `Completá ${label}` : `Elegí ${label}`;
      }
      const kind = KIND[issue.expected];
      if (kind) return mustBe(kind);
      // Un enum espera la lista de sus valores ("'A' | 'B'"), que no es un tipo.
      return KNOWN_TYPES.has(issue.expected) ? badFormat : `Elegí una opción válida${forField}`;
    }
    case ZodIssueCode.invalid_literal:
    case ZodIssueCode.invalid_enum_value:
    case ZodIssueCode.invalid_union_discriminator:
      return `Elegí una opción válida${forField}`;
    case ZodIssueCode.unrecognized_keys:
      return `${issue.keys.length === 1 ? 'Sobra un dato' : 'Sobran datos'}: ${issue.keys.join(', ')}`;
    case ZodIssueCode.invalid_string: {
      const v = issue.validation;
      if (v === 'email') return INVALID_EMAIL_MESSAGE;
      if (v === 'url') return 'Escribí una dirección web válida';
      if (v === 'datetime') return mustBe('una fecha y hora válidas');
      if (v === 'date') return mustBe('una fecha válida');
      if (v === 'time') return mustBe('una hora válida');
      return badFormat;
    }
    case ZodIssueCode.invalid_date:
      return mustBe('una fecha válida');
    case ZodIssueCode.too_small: {
      const n = issue.minimum;
      switch (issue.type) {
        case 'string':
          if (Number(n) === 1 && !issue.exact) {
            return label ? `Escribí ${label}` : 'Este dato no puede quedar vacío';
          }
          return issue.exact ? mustHave(chars(n)) : mustHave(`al menos ${chars(n)}`);
        case 'number':
        case 'bigint':
          if (issue.exact) return mustBe(`igual a ${num(n)}`);
          return mustBe(issue.inclusive ? `${num(n)} o más` : `mayor que ${num(n)}`);
        case 'array':
        case 'set':
          return issue.exact ? mustHave(elements(n)) : mustHave(`al menos ${elements(n)}`);
        case 'date':
          return mustBe(issue.inclusive ? `desde el ${date(n)}` : `posterior al ${date(n)}`);
        default:
          return undefined;
      }
    }
    case ZodIssueCode.too_big: {
      const n = issue.maximum;
      switch (issue.type) {
        case 'string':
          return issue.exact ? mustHave(chars(n)) : canHave(chars(n));
        case 'number':
        case 'bigint':
          if (issue.exact) return mustBe(`igual a ${num(n)}`);
          return mustBe(issue.inclusive ? `${num(n)} o menos` : `menor que ${num(n)}`);
        case 'array':
        case 'set':
          return issue.exact ? mustHave(elements(n)) : canHave(elements(n));
        case 'date':
          return mustBe(issue.inclusive ? `hasta el ${date(n)}` : `anterior al ${date(n)}`);
        default:
          return undefined;
      }
    }
    case ZodIssueCode.not_multiple_of:
      return mustBe(`múltiplo de ${num(issue.multipleOf)}`);
    case ZodIssueCode.not_finite:
      return mustBe('un número');
    case ZodIssueCode.custom:
    case ZodIssueCode.invalid_union:
    case ZodIssueCode.invalid_intersection_types:
    case ZodIssueCode.invalid_arguments:
    case ZodIssueCode.invalid_return_type:
      return review;
    default:
      return undefined;
  }
}

/** El mapa de errores de la API: todo en castellano, sin el nombre del campo. */
export const spanishErrorMap: ZodErrorMap = (issue, ctx) => ({
  message: spanishIssueMessage(issue) ?? ctx.defaultError,
});

/**
 * Los parámetros de un campo que dice su nombre en los mensajes:
 * `z.string(fieldLabel('el nombre')).min(1).max(160)` responde "Escribí el
 * nombre" o "El nombre puede tener hasta 160 caracteres". Vale para
 * `z.string`, `z.number`, `z.nativeEnum` y los demás constructores de zod.
 */
export function fieldLabel(label: string): { errorMap: ZodErrorMap } {
  return {
    errorMap: (issue, ctx) => ({ message: spanishIssueMessage(issue, label) ?? ctx.defaultError }),
  };
}
