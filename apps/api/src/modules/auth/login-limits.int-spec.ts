import { Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { apiErrorFromResponse, clientIpFromForwardedFor, loginSchema } from '@tienda3d/shared';
import * as argon2 from 'argon2';
import type { Express, Request } from 'express';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { trustInternalProxy } from '@/common/security/rate-limit';
import { truncateAll } from '../../../test/harness';

const PASSWORD = 'clave-de-prueba';
const WRONG = 'no-es-la-mia';
/** El límite del login: 10 por minuto por IP (`AuthController.login`). */
const LIMIT = 10;
/** Un email que no existe: sus intentos no bloquean ninguna cuenta (8 seguidos, `AuthService`). */
const NOBODY = 'nadie@plastik.local';
const TOO_MANY =
  /^Demasiados intentos seguidos\. Esperá (\d+ segundos?|1 minuto) y volvé a probar\.$/;

interface ErrorBody {
  code: string;
  message: string;
  details?: { issues?: { path: string; message: string }[] };
}

/**
 * F27·10: el login habla en castellano y su límite de 10 intentos por minuto
 * cuenta la IP de quien entra, no la del contenedor del panel. La cadena es
 * Caddy → panel → API: Caddy pisa el `X-Forwarded-For` del navegador con la IP
 * que ve, el panel manda solo la última entrada (`clientIpFromForwardedFor`) y
 * la API la cree solo a un salto de la red interna (`trustInternalProxy`, como
 * en main.ts). Acá los pedidos salen de 127.0.0.1, como los del panel por la
 * red de Compose, y cada caso usa sus propias IPs (las de documentación).
 */
describe('[int] El login en castellano y con el límite por IP de quien entra (F27·10)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const ana = { email: 'ana@plastik.local', password: PASSWORD };

  /**
   * Un intento de ingreso como lo manda el panel: `forwardedToPanel` es el
   * `X-Forwarded-For` que le llega al panel (el que pone Caddy).
   */
  const loginThroughPanel = (forwardedToPanel: string, body: object) => {
    const req = request(app.getHttpServer()).post('/auth/login');
    const clientIp = clientIpFromForwardedFor(forwardedToPanel);
    return (clientIp ? req.set('X-Forwarded-For', clientIp) : req).send(body);
  };
  /** Gasta los 10 intentos de una IP con una contraseña equivocada. */
  const exhaust = async (forwardedToPanel: (attempt: number) => string) => {
    for (let attempt = 1; attempt <= LIMIT; attempt++) {
      await loginThroughPanel(forwardedToPanel(attempt), { email: NOBODY, password: WRONG }).expect(
        401,
      );
    }
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    // Igual que main.ts: la IP de quien entra, la autenticación como guard global y el filtro.
    app.set('trust proxy', trustInternalProxy);
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: si supertest abre un
    // puerto al azar por pedido, en macOS puede caer en uno que otro proceso
    // ya escucha en 127.0.0.1 y el pedido le llega a ese (404).
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);

    await truncateAll(prisma);
    const { id: roleId } = await prisma.role.create({ data: { name: 'rol-ana' } });
    await prisma.user.create({
      data: { email: ana.email, name: 'Ana', passwordHash: await argon2.hash(PASSWORD), roleId },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  describe('los cuatro mensajes, en castellano', () => {
    it('un email inválido', async () => {
      const body = { email: 'ana', password: PASSWORD };
      const res = await loginThroughPanel('203.0.113.1', body).expect(400);
      expect((res.body as ErrorBody).details?.issues).toEqual([
        { path: 'email', message: 'Escribí un email válido' },
      ]);
      expect(JSON.stringify(res.body)).not.toContain('Invalid email');
      // El formulario del panel valida con el mismo esquema.
      expect(loginSchema.safeParse(body).error?.issues.map((i) => i.message)).toEqual([
        'Escribí un email válido',
      ]);
    });

    it('una contraseña corta', async () => {
      const body = { email: ana.email, password: '12345' };
      const res = await loginThroughPanel('203.0.113.2', body).expect(400);
      expect((res.body as ErrorBody).details?.issues).toEqual([
        { path: 'password', message: 'La contraseña tiene al menos 6 caracteres' },
      ]);
      expect(JSON.stringify(res.body)).not.toContain('String must contain');
      expect(loginSchema.safeParse(body).error?.issues.map((i) => i.message)).toEqual([
        'La contraseña tiene al menos 6 caracteres',
      ]);
    });

    it('demasiados intentos', async () => {
      await exhaust(() => '203.0.113.3');
      const res = await loginThroughPanel('203.0.113.3', ana).expect(429);
      const body = res.body as ErrorBody;
      expect(body.code).toBe('RATE_LIMIT');
      expect(body.message).toMatch(TOO_MANY);
      expect(JSON.stringify(body)).not.toContain('ThrottlerException');
      expect(Number(res.headers['retry-after-auth'])).toBeGreaterThan(0);
    });

    it('un error del servidor sin respuesta de la API (lo que antes decía "API 500")', async () => {
      // Lo que devuelve Next cuando el proxy del panel no llega a la API.
      const error = await apiErrorFromResponse(
        new Response('Internal Server Error', { status: 500 }),
      );
      expect(error.message).toBe(
        'Ocurrió un error interno. Volvé a intentar; si persiste, avisá al equipo.',
      );
      expect(error.message).not.toContain('API 500');
    });
  });

  describe('el límite cuenta la IP de quien entra por el panel', () => {
    it('los intentos de una IP no frenan a otra', async () => {
      await exhaust(() => '203.0.113.10');
      await loginThroughPanel('203.0.113.10', ana).expect(429);

      // Ana entra desde otra conexión, y otro que se equivoca recibe su 401.
      await loginThroughPanel('198.51.100.10', ana).expect(200);
      await loginThroughPanel('198.51.100.11', { email: NOBODY, password: WRONG }).expect(401);
    });

    it('un X-Forwarded-For falso no esquiva el límite: cuenta lo que vio Caddy', async () => {
      // Aunque el navegador mande otra IP en cada intento, y aunque un proxy de
      // adelante la sumara a la izquierda, el panel se queda con la que vio Caddy.
      await exhaust((attempt) => `192.0.2.${attempt}, 203.0.113.20`);
      const res = await loginThroughPanel('192.0.2.99, 203.0.113.20', ana).expect(429);
      expect((res.body as ErrorBody).message).toMatch(TOO_MANY);
    });

    it('ni hacerse pasar por otra IP: los intentos no frenan a la persona que nombra', async () => {
      // Quien intenta desde 203.0.113.30 nombra la IP de Ana en cada intento.
      await exhaust(() => '198.51.100.30, 203.0.113.30');
      await loginThroughPanel('198.51.100.30, 203.0.113.30', ana).expect(429);
      await loginThroughPanel('198.51.100.30', ana).expect(200);
    });

    it('la API cree el encabezado solo de un salto de la red interna', () => {
      // La resolución de `req.ip` de Express con el `trust proxy` de esta app.
      const express = app.getHttpAdapter().getInstance() as Express;
      const ipOf = (remoteAddress: string, forwardedFor?: string): string | undefined => {
        const req = Object.create(express.request, {
          headers: { value: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {} },
          socket: { value: { remoteAddress } },
        }) as Request;
        return req.ip;
      };

      // El panel, por la red de Compose: cuenta la IP que manda.
      expect(ipOf('172.18.0.5', '198.51.100.40')).toBe('198.51.100.40');
      expect(ipOf('::ffff:172.18.0.5', '198.51.100.40')).toBe('198.51.100.40');
      // Un solo salto: lo de la izquierda no cuenta.
      expect(ipOf('172.18.0.5', '192.0.2.1, 198.51.100.40')).toBe('198.51.100.40');
      // Desde una dirección pública, el encabezado no cuenta: ni esquiva el
      // límite ni se hace pasar por otra IP.
      expect(ipOf('203.0.113.40', '198.51.100.40')).toBe('203.0.113.40');
      expect(ipOf('2001:db8::40', '198.51.100.40')).toBe('2001:db8::40');
      // Sin el encabezado (el sitio y su worker), la de la conexión.
      expect(ipOf('172.18.0.6')).toBe('172.18.0.6');
    });
  });
});
