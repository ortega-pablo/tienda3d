import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { PrismaService } from '@/common/prisma/prisma.service';
import { verifyRequest, type EventVerification } from './event-signature';
import { hashIntegrationKey, sameHash } from './integration-keys';
import { INTEGRATION_SCOPES_KEY } from './integration-scopes.decorator';
import { hasBody } from './raw-body';

export interface IntegrationClientRef {
  id: string;
  name: string;
  scopes: string[];
}

/** No se reescribe `lastUsedAt` en cada llamada: alcanza con una vez por minuto. */
const LAST_USED_EVERY_MS = 60_000;

const SIGNATURE_ERRORS: Record<Exclude<EventVerification, { ok: true }>['reason'], string> = {
  missing: 'Falta la firma de la llamada',
  malformed: 'La firma de la llamada está mal formada',
  stale: 'La firma de la llamada venció: la hora está a más de 5 minutos',
  'bad-signature': 'La firma de la llamada no es válida',
};

type IntegrationRequest = Request & { integrationClient?: IntegrationClientRef; rawBody?: Buffer };

/**
 * Autenticación de la API de integración (plan F11·1, §5.5): `Authorization:
 * Bearer <clave>`. Se compara el SHA-256 de la clave contra las claves activas
 * en tiempo constante (son pocas: el sitio, y dos durante una rotación).
 *
 * Además de la clave, cada llamada va firmada con `EVENTS_SECRET_SF_TO_T3D`
 * (F29·1, D41): el método, la ruta, la hora y el cuerpo crudo (ver
 * `signRequest`). Sin firma, con una de más de 5 minutos o con algo cambiado,
 * 401. Una firma repetida dentro de la ventana repite una llamada idéntica, con
 * la misma `Idempotency-Key` o el mismo `externalId`: no tiene efecto.
 */
@Injectable()
export class IntegrationAuthGuard implements CanActivate {
  private readonly secrets: string[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
    config: ConfigService,
  ) {
    const secret = config.get<string>('EVENTS_SECRET_SF_TO_T3D');
    this.secrets = secret ? [secret] : [];
    if (!secret) {
      new Logger(IntegrationAuthGuard.name).warn(
        'Sin EVENTS_SECRET_SF_TO_T3D: la API de integración rechaza todas las llamadas del sitio.',
      );
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<IntegrationRequest>();
    const header = req.headers.authorization ?? '';
    const match = /^Bearer (\S+)$/.exec(header);
    if (!match) throw new UnauthorizedException('Falta la clave de integración');
    // Antes que la clave: sin el secreto no se llega ni a la base.
    this.checkSignature(req);

    const hash = hashIntegrationKey(match[1]!);
    const active = await this.prisma.integrationClient.findMany({
      where: { revokedAt: null },
      select: { id: true, name: true, keyHash: true, scopes: true, lastUsedAt: true },
    });
    // Se recorren todas para que el tiempo no dependa de cuál coincide.
    let client: (typeof active)[number] | undefined;
    for (const candidate of active) {
      if (sameHash(candidate.keyHash, hash)) client = candidate;
    }
    if (!client) throw new UnauthorizedException('Clave de integración inválida');

    const required =
      this.reflector.getAllAndOverride<string[] | undefined>(INTEGRATION_SCOPES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const missing = required.filter((s) => !client.scopes.includes(s));
    if (missing.length) {
      throw new ForbiddenException(`La clave no tiene el alcance ${missing.join(', ')}`);
    }

    if (!client.lastUsedAt || Date.now() - client.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
      await this.prisma.integrationClient.update({
        where: { id: client.id },
        data: { lastUsedAt: new Date() },
      });
    }
    req.integrationClient = { id: client.id, name: client.name, scopes: client.scopes };
    return true;
  }

  private checkSignature(req: IntegrationRequest): void {
    if (!this.secrets.length) {
      throw new UnauthorizedException('La API de integración no tiene con qué verificar la firma');
    }
    // Un cuerpo que no se guardó no se puede verificar: no se lo deja pasar sin firmar.
    if (req.rawBody === undefined && hasBody(req)) {
      throw new UnauthorizedException('No se pudo leer el cuerpo de la llamada para verificarlo');
    }
    const result = verifyRequest({
      secrets: this.secrets,
      timestamp: single(req.headers['x-tp-timestamp']),
      signature: single(req.headers['x-tp-signature']),
      request: {
        method: req.method,
        path: req.originalUrl,
        contentType: req.headers['content-type'],
        idempotencyKey: single(req.headers['idempotency-key']),
        body: req.rawBody ?? Buffer.alloc(0),
      },
    });
    if (!result.ok) throw new UnauthorizedException(SIGNATURE_ERRORS[result.reason]);
  }
}

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
