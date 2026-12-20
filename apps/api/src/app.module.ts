import { type MiddlewareConsumer, Module, type NestModule, RequestMethod } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { validateEnv } from './common/config/env.schema';
import { requestContext, requestId } from './common/logging/request-id';
import { tooManyAttemptsMessage } from './common/security/rate-limit';
import { PrismaModule } from './common/prisma/prisma.module';
import { StorageModule } from './common/storage/storage.module';
import { PriceInputsModule } from './common/price-inputs/price-inputs.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { CategoriesModule } from './modules/categories/categories.module';
import { ChannelsModule } from './modules/channels/channels.module';
import { CustomersModule } from './modules/customers/customers.module';
import { DatabaseBackupModule } from './modules/database-backup/database-backup.module';
import { HealthModule } from './modules/health/health.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { KeychainScaleTiersModule } from './modules/keychain-scale-tiers/keychain-scale-tiers.module';
import { KeychainTiersModule } from './modules/keychain-tiers/keychain-tiers.module';
import { MachinesModule } from './modules/machines/machines.module';
import { MaterialsModule } from './modules/materials/materials.module';
import { ParametersModule } from './modules/parameters/parameters.module';
import { ProductionsModule } from './modules/productions/productions.module';
import { ProductsModule } from './modules/products/products.module';
import { QuotesModule } from './modules/quotes/quotes.module';
import { ReportsModule } from './modules/reports/reports.module';
import { RolesModule } from './modules/roles/roles.module';
import { SuppliersModule } from './modules/suppliers/suppliers.module';
import { UsersModule } from './modules/users/users.module';
import { WebCatalogModule } from './modules/web-catalog/web-catalog.module';
import { StorefrontIntegrationModule } from './modules/storefront-integration/storefront-integration.module';
import { WebOrdersModule } from './modules/web-orders/web-orders.module';
import { WebQuoteRequestsModule } from './modules/web-quote-requests/web-quote-requests.module';
import { InboundEventsModule } from './modules/inbound-events/inbound-events.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, validate: validateEnv }),
    // NestJS aplica TODOS los throttlers a cada ruta, no sólo el "matching".
    // Por eso `auth` global queda generoso (similar al default) y los límites
    // estrictos contra brute-force se ponen route-by-route con @Throttle()
    // (login: 10/min, refresh: 30/min). Así /auth/me, que se llama por cada
    // navegación a una ruta protegida, no se trabaja por el límite de auth.
    //
    // Cuentan la IP de quien entra por el panel, no la del contenedor del panel
    // (F27·10): el panel la manda en `x-forwarded-for` y main.ts solo se la cree
    // a un salto de la red interna (common/security/rate-limit.ts). Quienes
    // entran desde la misma red (la oficina detrás de un router) comparten la
    // IP; la defensa por persona contra fuerza bruta es el bloqueo por cuenta
    // de AuthService. El 429 dice en castellano cuánto esperar.
    ThrottlerModule.forRoot({
      throttlers: [
        { name: 'default', ttl: 60_000, limit: 120 },
        { name: 'auth', ttl: 60_000, limit: 120 },
      ],
      errorMessage: (_context, { timeToBlockExpire }) => tooManyAttemptsMessage(timeToBlockExpire),
    }),
    ScheduleModule.forRoot(),
    LoggerModule.forRoot({
      pinoHttp: {
        transport:
          process.env.NODE_ENV !== 'production'
            ? { target: 'pino-pretty', options: { singleLine: true } }
            : undefined,
        autoLogging: true,
        // Mismo id en los logs de los dos sistemas (ver common/logging/request-id.ts).
        genReqId: requestId,
        redact: ['req.headers.authorization', 'req.headers.cookie'],
      },
    }),
    PrismaModule,
    StorageModule,
    PriceInputsModule,
    AuditModule,
    AuthModule,
    UsersModule,
    RolesModule,
    ParametersModule,
    MachinesModule,
    SuppliersModule,
    MaterialsModule,
    ChannelsModule,
    CategoriesModule,
    WebCatalogModule,
    StorefrontIntegrationModule,
    WebOrdersModule,
    WebQuoteRequestsModule,
    InboundEventsModule,
    ProductsModule,
    CustomersModule,
    QuotesModule,
    KeychainTiersModule,
    KeychainScaleTiersModule,
    ProductionsModule,
    ReportsModule,
    IntegrationsModule,
    DatabaseBackupModule,
    HealthModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // El request en curso, para que el outbox guarde su id con cada aviso al
    // sitio (F29·2, ver common/logging/request-id.ts).
    consumer.apply(requestContext).forRoutes({ path: '*', method: RequestMethod.ALL });
  }
}
