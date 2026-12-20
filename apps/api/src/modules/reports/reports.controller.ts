import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import {
  MARGINS_PERMISSION,
  NO_INVOICE_PERMISSION,
  Permissions,
} from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import type { AccessPayload } from '../auth/auth.service';
import { CsvService } from './csv.service';
import { ReportsService, dashboardWithoutMargins } from './reports.service';

/**
 * Sin "Ver precios sin factura" (F25·3, D27), las cotizaciones del canal sin
 * factura no entran en el tablero ni en el CSV.
 */
const canNoInvoice = (user: AccessPayload) => user.permissions.includes(NO_INVOICE_PERMISSION);

/** Si quien pide puede ver el costo y el valor del stock (F25·7 y F25·8, D26). */
const canSeeMargins = (user: AccessPayload) => user.permissions.includes(MARGINS_PERMISSION);

@UseGuards(PermissionsGuard)
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly csv: CsvService,
  ) {}

  @Permissions('quote:read')
  @Get('dashboard')
  async dashboard(@CurrentUser() user: AccessPayload) {
    const kpis = await this.reports.dashboard(canNoInvoice(user));
    // El costo de las producciones del mes (F25·7) y el valor en stock (F25·8)
    // salen solo con "Ver costos y márgenes" (D26).
    return canSeeMargins(user) ? kpis : dashboardWithoutMargins(kpis);
  }

  @Permissions('quote:export')
  @Get('quotes.csv')
  async quotesCsv(@Res() res: Response, @CurrentUser() user: AccessPayload): Promise<void> {
    const csv = await this.csv.quotesCsv(canNoInvoice(user));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="cotizaciones.csv"');
    res.send(csv);
  }

  @Permissions('stock:read')
  @Get('stock-movements.csv')
  async stockMovementsCsv(
    @Query('materialId') materialId: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const csv = await this.csv.stockMovementsCsv(materialId);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="movimientos-stock.csv"');
    res.send(csv);
  }

  @Permissions('stock:read')
  @Get('stock-snapshot.csv')
  async stockSnapshotCsv(@Res() res: Response, @CurrentUser() user: AccessPayload): Promise<void> {
    // El precio vigente y el valor en stock, solo con "Ver costos y márgenes" (F25·8).
    const csv = await this.csv.stockSnapshotCsv(canSeeMargins(user));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="stock-actual.csv"');
    res.send(csv);
  }
}
