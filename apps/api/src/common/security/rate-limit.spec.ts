import { apiErrorFromResponse, clientIpFromForwardedFor } from '@tienda3d/shared';
import { isInternalAddress, tooManyAttemptsMessage, trustInternalProxy } from './rate-limit';

/**
 * F27·10: las dos mitades de la IP del límite por IP. `clientIpFromForwardedFor`
 * vive en `@tienda3d/shared` porque la usa el panel, que no tiene runner de
 * tests: se prueba acá. El recorrido por HTTP está en
 * `modules/auth/login-limits.int-spec.ts`.
 */
describe('clientIpFromForwardedFor (el panel)', () => {
  it('toma la IP que puso Caddy', () => {
    expect(clientIpFromForwardedFor('203.0.113.7')).toBe('203.0.113.7');
    expect(clientIpFromForwardedFor(' 2001:db8::7 ')).toBe('2001:db8::7');
  });

  it('de una lista se queda con la última: lo que suma el navegador a la izquierda no cuenta', () => {
    expect(clientIpFromForwardedFor('1.1.1.1, 198.51.100.2, 203.0.113.7')).toBe('203.0.113.7');
  });

  it('una IPv4 escrita como IPv6 es la misma', () => {
    expect(clientIpFromForwardedFor('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(clientIpFromForwardedFor('::FFFF:203.0.113.7')).toBe('203.0.113.7');
  });

  it('sin encabezado, o si la última entrada no es una IP, no reenvía nada', () => {
    for (const value of [
      null,
      undefined,
      '',
      ' ',
      '203.0.113.7, ',
      'unknown',
      '203.0.113.7:4321',
      '256.1.1.1',
      '01.2.3.4',
      '1.2.3',
      'fe80::1%eth0',
      '1:2:3:4:5:6:7:8:9',
      '1::2::3',
      '[2001:db8::7]',
      '203.0.113.7 198.51.100.2',
    ]) {
      expect(clientIpFromForwardedFor(value)).toBeNull();
    }
  });

  it('acepta las formas de IPv6', () => {
    for (const ip of ['::1', '::', 'fd12:3456:789a::1', '1:2:3:4:5:6:7:8', '64:ff9b::192.0.2.33']) {
      expect(clientIpFromForwardedFor(ip)).toBe(ip);
    }
  });
});

describe('trustInternalProxy (la API)', () => {
  it('confía en quien abre la conexión si es de la red interna', () => {
    for (const address of [
      '127.0.0.1',
      '::1',
      '::ffff:127.0.0.1',
      '172.18.0.5',
      '::ffff:172.18.0.5',
      '10.0.3.4',
      '192.168.65.1',
      'fd00::5',
    ]) {
      expect(isInternalAddress(address)).toBe(true);
      expect(trustInternalProxy(address, 0)).toBe(true);
    }
  });

  it('no confía en una dirección pública ni en lo que no es una IP', () => {
    for (const address of ['203.0.113.7', '::ffff:8.8.8.8', '2001:db8::1', '172.32.0.1', 'x']) {
      expect(trustInternalProxy(address, 0)).toBe(false);
    }
  });

  it('confía en un solo salto: lo que viene detrás en el encabezado no se cree', () => {
    expect(trustInternalProxy('172.18.0.5', 1)).toBe(false);
    expect(trustInternalProxy('127.0.0.1', 2)).toBe(false);
  });
});

describe('los mensajes del límite y de un error sin respuesta de la API', () => {
  it('el 429 dice cuánto esperar, en castellano', () => {
    expect(tooManyAttemptsMessage(60)).toBe(
      'Demasiados intentos seguidos. Esperá 1 minuto y volvé a probar.',
    );
    expect(tooManyAttemptsMessage(42)).toBe(
      'Demasiados intentos seguidos. Esperá 42 segundos y volvé a probar.',
    );
    expect(tooManyAttemptsMessage(1)).toBe(
      'Demasiados intentos seguidos. Esperá 1 segundo y volvé a probar.',
    );
    expect(tooManyAttemptsMessage(0)).toContain('Esperá 1 segundo');
    expect(tooManyAttemptsMessage(150)).toContain('Esperá 3 minutos');
  });

  it('un 500 o un 502 sin mensaje de la API ya no dice "API 500"', async () => {
    const page = (status: number, body: string) => ({ status, text: async () => body });
    const sinApi = await apiErrorFromResponse(page(500, 'Internal Server Error'));
    expect(sinApi.message).toBe(
      'Ocurrió un error interno. Volvé a intentar; si persiste, avisá al equipo.',
    );
    expect(sinApi.code).toBe('INTERNAL');
    expect((await apiErrorFromResponse(page(502, ''))).message).toBe(sinApi.message);
    expect((await apiErrorFromResponse(page(429, ''))).message).toBe(
      'Demasiadas solicitudes. Esperá unos segundos e intentá de nuevo.',
    );
    // Con el envelope de la API, manda el mensaje de la API.
    const conApi = await apiErrorFromResponse(
      page(401, JSON.stringify({ code: 'UNAUTHORIZED', message: 'Credenciales inválidas' })),
    );
    expect(conApi.message).toBe('Credenciales inválidas');
  });
});
