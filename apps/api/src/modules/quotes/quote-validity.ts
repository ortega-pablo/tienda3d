import { addBusinessDays, startOfTodayInArgentina } from '@/common/utils/date';

/** Validez de una cotización: 15 días hábiles, una regla fija del negocio. */
export const QUOTE_VALIDITY_BUSINESS_DAYS = 15;

/** "Válida hasta" de una cotización que se emite (o se vuelve a enviar vencida) en `from`. */
export function quoteValidUntil(from: Date): Date {
  return addBusinessDays(from, QUOTE_VALIDITY_BUSINESS_DAYS);
}

/**
 * Si la validez ya se cumplió (F27·7, D40). "Válida hasta" es un día de
 * Argentina: ese día entero la cotización vale, y deja de valer a las 00:00 del
 * siguiente, sin importar la hora que quedó guardada. Sin fecha, no vence.
 */
export function isValidityOver(validUntil: Date | null, now: Date): boolean {
  return validUntil !== null && validUntil.getTime() < startOfTodayInArgentina(now).getTime();
}
