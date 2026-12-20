import { Injectable } from '@nestjs/common';
import { stockMovementDelta } from '@tienda3d/shared';
import { PrismaService } from '@/common/prisma/prisma.service';
import { dec } from '@/common/utils/decimal';
import { visibleQuotes } from '../pricing/no-invoice';

@Injectable()
export class CsvService {
  constructor(private readonly prisma: PrismaService) {}

  /** `noInvoice`: sin "Ver precios sin factura" quedan afuera las del canal sin factura (F25·3). */
  async quotesCsv(noInvoice: boolean): Promise<string> {
    const quotes = await this.prisma.quote.findMany({
      where: visibleQuotes(noInvoice),
      orderBy: { createdAt: 'desc' },
      include: {
        channel: { select: { name: true } },
        items: { select: { id: true } },
      },
    });
    const rows = quotes.map((q) => ({
      Codigo: q.code,
      Cliente: q.customerName,
      Email: q.customerEmail ?? '',
      Telefono: q.customerPhone ?? '',
      Tipo: q.type,
      Estado: q.status,
      Canal: q.channel?.name ?? '',
      ConFactura: q.withInvoice ? 'Sí' : 'No',
      Items: q.items.length,
      Subtotal: dec(q.subtotal).toFixed(2),
      Descuento: dec(q.discount).toFixed(2),
      Total: dec(q.total).toFixed(2),
      Fecha: q.createdAt.toISOString(),
      ValidaHasta: q.validUntil ? q.validUntil.toISOString() : '',
    }));
    return toCsv(rows);
  }

  /**
   * "Cantidad" es cuánto cambió el stock, con su signo: negativa en lo que resta
   * (consumos, desperdicios y ajustes que restan), como el historial del panel
   * (F27·3).
   */
  async stockMovementsCsv(materialId: string | undefined): Promise<string> {
    const movements = await this.prisma.stockMovement.findMany({
      where: materialId ? { materialId } : undefined,
      orderBy: { createdAt: 'desc' },
      include: {
        material: { select: { name: true, unit: true } },
        production: { select: { code: true } },
        createdBy: { select: { name: true } },
      },
    });
    const rows = movements.map((m) => ({
      Fecha: m.createdAt.toISOString(),
      Insumo: m.material.name,
      Tipo: m.type,
      Cantidad: stockMovementDelta(m.type, dec(m.quantity)).toFixed(3),
      Unidad: m.material.unit,
      OP: m.production?.code ?? '',
      Notas: m.notes ?? '',
      Usuario: m.createdBy.name,
    }));
    return toCsv(rows);
  }

  /**
   * `withCost`: el precio vigente y el valor en stock salen solo con "Ver
   * costos y márgenes" (F25·8, D26); sin él, el CSV no trae esas columnas.
   */
  async stockSnapshotCsv(withCost: boolean): Promise<string> {
    const materials = await this.prisma.material.findMany({
      where: { isActive: true },
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
      include: {
        suppliers: {
          where: { isCurrent: true },
          take: 1,
          include: { supplier: { select: { name: true } } },
        },
      },
    });
    const rows = materials.map((m) => {
      const current = m.suppliers[0];
      const stock = dec(m.currentStock);
      const price = current ? dec(current.price) : 0;
      const row = {
        Insumo: m.name,
        SKU: m.sku ?? '',
        Tipo: m.type,
        Marca: m.brand ?? '',
        Color: m.color ?? '',
        Stock: stock.toFixed(3),
        Unidad: m.unit,
        StockMinimo: dec(m.minStock).toFixed(3),
        DesperdicioPct: dec(m.wastePct).toFixed(2),
        ProveedorVigente: current?.supplier.name ?? '',
      };
      if (!withCost) return row;
      return {
        ...row,
        PrecioVigente: price.toFixed(2),
        ValorEnStock: (price * stock).toFixed(2),
      };
    });
    return toCsv(rows);
  }
}

/**
 * Caracteres con los que Excel y LibreOffice interpretan una celda como
 * fórmula. Un cliente cargado como `=HYPERLINK(...)` se ejecutaría al abrir el
 * archivo — y el destino de estos exports es exactamente Excel: el proyecto
 * entero nació de una planilla.
 */
const FORMULA_PREFIXES = ['=', '+', '-', '@'];

/**
 * Un número negativo ("-3.000", la cantidad de un movimiento que resta) empieza
 * con "-" pero no es una fórmula: queda como número para que la planilla lo sume.
 */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

export function toCsv(rows: Array<Record<string, string | number>>): string {
  if (rows.length === 0) return '';
  const headers = Object.keys(rows[0]!);
  const escape = (v: unknown): string => {
    let s = v == null ? '' : String(v);
    // Neutralizar fórmulas ANTES de escapar comillas: la comilla simple hace
    // que la planilla trate el contenido como texto literal.
    if (s.length > 0 && FORMULA_PREFIXES.includes(s[0]!) && !PLAIN_NUMBER.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escape(row[h])).join(','));
  }
  return lines.join('\n');
}
