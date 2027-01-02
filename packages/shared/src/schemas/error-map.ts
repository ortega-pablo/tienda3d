import { z } from 'zod';
import { countLabel } from '../count-label';
import { INVALID_EMAIL_MESSAGE } from './common';

/**
 * Los mensajes de validación en castellano (F27·21). Los de zod por defecto
 * están en inglés ("Invalid input: expected string, received undefined", "Too
 * big: expected string to have <=160 characters") y el panel los descartaba
 * por eso: el aviso quedaba en un genérico que no decía qué dato estaba mal.
 *
 * - `spanishErrorMap` es el mapa de la API entera: se instala una vez con
 *   `z.config({ customError })` (en `zod-validation.pipe.ts`) y habla de "este
 *   dato".
 * - `fieldLabel('el teléfono')` le pone nombre a un campo:
 *   `z.string(fieldLabel('el teléfono')).max(60)` responde "El teléfono puede
 *   tener hasta 60 caracteres". El nombre va con su artículo, y con "los" o
 *   "las" el verbo va en plural ("Las notas pueden tener…").
 *
 * Un mensaje escrito en el schema o en un check (`.email(INVALID_EMAIL_MESSAGE)`,
 * `.min(1, 'Escribí el nombre')`) gana sobre los dos: zod 4 consulta primero el
 * del check, después el del schema (`fieldLabel`) y recién después el global.
 */

type Issue = z.core.$ZodRawIssue;
type ErrorMap = z.core.$ZodErrorMap;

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
  string: 'un texto',
  number: 'un número',
  int: 'un número entero',
  bigint: 'un número entero',
  nan: 'un número',
  boolean: 'sí o no',
  date: 'una fecha',
  array: 'una lista',
};

/** Lo que se escribe se pide con "Escribí"; lo demás, con "Completá". */
const WRITTEN = new Set(['string', 'number', 'int', 'bigint', 'date']);

const isMissing = (input: unknown) => input === undefined || input === null;

/**
 * El mensaje en castellano de un error de zod, con el nombre del campo si lo
 * tiene. Siempre da uno: lo que no tiene un mensaje propio pide revisar el dato.
 */
export function spanishIssueMessage(issue: Issue, label?: string): string {
  const s = subjectOf(label);
  const forField = label ? ` para ${label}` : '';
  const review = label ? `Revisá ${label}` : 'Revisá este dato';
  const missing = label ? `Completá ${label}` : 'Falta completar este dato';
  const mustBe = (what: string) => `${s.text} ${conj(s, 'tiene', 'tienen')} que ser ${what}`;
  const mustHave = (what: string) => `${s.text} ${conj(s, 'tiene', 'tienen')} que tener ${what}`;
  const canHave = (what: string) => `${s.text} ${conj(s, 'puede', 'pueden')} tener hasta ${what}`;
  const badFormat = `${s.text} no ${conj(s, 'tiene', 'tienen')} un formato válido`;

  switch (issue.code) {
    case 'invalid_type': {
      // Sin el dato (o con null donde no se acepta): se pide que lo completen.
      if (isMissing(issue.input)) {
        return label && WRITTEN.has(issue.expected) ? `Escribí ${label}` : missing;
      }
      const kind = KIND[issue.expected];
      return kind ? mustBe(kind) : badFormat;
    }
    case 'invalid_value':
      // Un enum o un literal: lo que falta se pide elegir.
      if (isMissing(issue.input)) return label ? `Elegí ${label}` : missing;
      return `Elegí una opción válida${forField}`;
    case 'unrecognized_keys':
      return `${issue.keys.length === 1 ? 'Sobra un dato' : 'Sobran datos'}: ${issue.keys.join(', ')}`;
    case 'invalid_format': {
      const f = issue.format;
      if (f === 'email') return INVALID_EMAIL_MESSAGE;
      if (f === 'url') return 'Escribí una dirección web válida';
      if (f === 'datetime') return mustBe('una fecha y hora válidas');
      if (f === 'date') return mustBe('una fecha válida');
      if (f === 'time') return mustBe('una hora válida');
      return badFormat;
    }
    case 'too_small': {
      const n = issue.minimum;
      switch (issue.origin) {
        case 'string':
          if (Number(n) === 1 && !issue.exact) {
            return label ? `Escribí ${label}` : 'Este dato no puede quedar vacío';
          }
          return issue.exact ? mustHave(chars(n)) : mustHave(`al menos ${chars(n)}`);
        case 'number':
        case 'int':
        case 'bigint':
          if (issue.exact) return mustBe(`igual a ${num(n)}`);
          return mustBe(issue.inclusive ? `${num(n)} o más` : `mayor que ${num(n)}`);
        case 'array':
        case 'set':
          return issue.exact ? mustHave(elements(n)) : mustHave(`al menos ${elements(n)}`);
        case 'date':
          return mustBe(issue.inclusive ? `desde el ${date(n)}` : `posterior al ${date(n)}`);
        default:
          return review;
      }
    }
    case 'too_big': {
      const n = issue.maximum;
      switch (issue.origin) {
        case 'string':
          return issue.exact ? mustHave(chars(n)) : canHave(chars(n));
        case 'number':
        case 'int':
        case 'bigint':
          if (issue.exact) return mustBe(`igual a ${num(n)}`);
          return mustBe(issue.inclusive ? `${num(n)} o menos` : `menor que ${num(n)}`);
        case 'array':
        case 'set':
          return issue.exact ? mustHave(elements(n)) : canHave(elements(n));
        case 'date':
          return mustBe(issue.inclusive ? `hasta el ${date(n)}` : `anterior al ${date(n)}`);
        default:
          return review;
      }
    }
    case 'not_multiple_of':
      return mustBe(`múltiplo de ${num(issue.divisor)}`);
    case 'invalid_union':
      return issue.discriminator ? `Elegí una opción válida${forField}` : review;
    default:
      // custom, invalid_key, invalid_element: sin un mensaje propio, se pide revisar.
      return review;
  }
}

/** El mapa de errores de la API: todo en castellano, sin el nombre del campo. */
export const spanishErrorMap: ErrorMap = (issue) => spanishIssueMessage(issue);

/**
 * Los parámetros de un campo que dice su nombre en los mensajes:
 * `z.string(fieldLabel('el nombre')).min(1).max(160)` responde "Escribí el
 * nombre" o "El nombre puede tener hasta 160 caracteres". Vale para
 * `z.string`, `z.number`, `z.nativeEnum` y los demás constructores de zod, y
 * para sus checks (zod 4 le pasa al schema los errores de sus checks).
 */
export function fieldLabel(label: string): { error: ErrorMap } {
  return { error: (issue) => spanishIssueMessage(issue, label) };
}
