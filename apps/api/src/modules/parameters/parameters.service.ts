import { BadRequestException, Injectable } from '@nestjs/common';
import { AuditService } from '@/modules/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';

export interface ParameterDto {
  key: string;
  value: string;
  description: string | null;
  updatedAt: Date;
}

const NUMERIC_KEYS = new Set([
  'kwh_cost',
  'labor_hour_cost',
  'design_hour_cost',
  'contingency_pct',
  'reinvestment_pct',
  'unified_regime_pct',
  'direct_sale_commission_pct',
  // Logic C v3 — extra markup over labor and electricity costs.
  'labor_markup_pct',
  'kwh_markup_pct',
  // Keychain quote: cuántos llaveros entran en una bandeja típica.
  'keychain_batch_size',
  // Markup default para cotizaciones a medida (ADHOC libre).
  'adhoc_default_markup_pct',
  // Paso de redondeo de los precios finales de venta (0 = sin redondeo).
  'price_rounding_step',
  // Alícuota de IVA aplicada en canales DETALLADO con appliesIva.
  'iva_pct',
]);

/** Params que deben ser enteros positivos (≥ 1). */
const INTEGER_KEYS = new Set(['keychain_batch_size']);

/** Params que deben ser enteros ≥ 0 (permiten 0 para "desactivado"). */
const NONNEG_INTEGER_KEYS = new Set(['price_rounding_step']);

/** Percentage params with a hard 0..100 ceiling (block typos like "1500"). */
const PCT_KEYS = new Set([
  'contingency_pct',
  'reinvestment_pct',
  'unified_regime_pct',
  'direct_sale_commission_pct',
  'labor_markup_pct',
  'kwh_markup_pct',
  'iva_pct',
  // adhoc_default_markup_pct admite > 100% (markups de 200%, 300%
  // son comunes en piezas chicas personalizadas), así que NO se
  // agrega a este set — se valida ≥ 0 vía NUMERIC_KEYS.
]);

/**
 * Los parámetros que ve y cambia quien no tiene "Ver costos y márgenes"
 * (F25·8, D26): el tamaño de la tanda de llaveros (lo lee el cotizador), la
 * comisión de Venta Directa y el régimen unificado (los lee Canales), el IVA,
 * el redondeo y la moneda. Los de costo (mano de obra, energía, hora de diseño,
 * contingencia, reinversión, los recargos sobre la mano de obra y la energía y
 * el markup por defecto de las cotizaciones a medida) quedan para quien lo
 * tiene. Es una lista de lo que se puede ver, no de lo que se tapa: un
 * parámetro nuevo queda tapado hasta que alguien lo sume acá.
 */
export const PARAMETERS_WITHOUT_MARGINS: readonly string[] = [
  'keychain_batch_size',
  'direct_sale_commission_pct',
  'unified_regime_pct',
  'iva_pct',
  'price_rounding_step',
  'currency',
];

/** Los parámetros sin los de costo, para quien no tiene "Ver costos y márgenes" (F25·8). */
export function parametersWithoutMargins(params: ParameterDto[]): ParameterDto[] {
  return params.filter((p) => PARAMETERS_WITHOUT_MARGINS.includes(p.key));
}

/** Las claves de un cambio que solo puede hacer quien tiene "Ver costos y márgenes" (F25·8). */
export function costParameterKeys(values: Record<string, string>): string[] {
  return Object.keys(values).filter((key) => !PARAMETERS_WITHOUT_MARGINS.includes(key));
}

@Injectable()
export class ParametersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<ParameterDto[]> {
    return this.prisma.globalParam.findMany({ orderBy: { key: 'asc' } });
  }

  async getNumeric(key: string): Promise<number> {
    const p = await this.prisma.globalParam.findUnique({ where: { key } });
    if (!p) throw new BadRequestException(`Parámetro inexistente: ${key}`);
    const n = Number(p.value);
    if (!Number.isFinite(n)) throw new BadRequestException(`Parámetro no numérico: ${key}`);
    return n;
  }

  async update(values: Record<string, string>, actorId: string): Promise<ParameterDto[]> {
    const entries = Object.entries(values);
    for (const [key, value] of entries) {
      if (NUMERIC_KEYS.has(key)) {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0) {
          throw new BadRequestException(`Valor inválido para ${key}`);
        }
        if (PCT_KEYS.has(key) && n > 100) {
          throw new BadRequestException(`${key} no puede superar 100%`);
        }
        if (INTEGER_KEYS.has(key) && (!Number.isInteger(n) || n < 1)) {
          throw new BadRequestException(`${key} debe ser un entero ≥ 1`);
        }
        if (NONNEG_INTEGER_KEYS.has(key) && (!Number.isInteger(n) || n < 0)) {
          throw new BadRequestException(`${key} debe ser un entero ≥ 0`);
        }
      }
      if (key === 'currency' && !/^[A-Z]{3}$/.test(value)) {
        throw new BadRequestException('Currency debe ser código ISO de 3 letras');
      }
    }

    const previous = await this.prisma.globalParam.findMany({
      where: { key: { in: entries.map(([k]) => k) } },
    });
    const beforeMap = Object.fromEntries(previous.map((p) => [p.key, p.value]));

    await this.prisma.$transaction(
      entries.map(([key, value]) =>
        this.prisma.globalParam.upsert({
          where: { key },
          update: { value },
          create: { key, value },
        }),
      ),
    );

    for (const [key, value] of entries) {
      if (beforeMap[key] !== value) {
        await this.audit.record({
          actorId,
          entity: 'GlobalParam',
          entityId: key,
          action: 'update',
          before: { value: beforeMap[key] ?? null },
          after: { value },
        });
      }
    }
    return this.list();
  }
}
