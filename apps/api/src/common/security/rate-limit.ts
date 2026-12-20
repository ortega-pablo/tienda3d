import { BlockList, isIP } from 'node:net';

/**
 * El límite de intentos por IP (F27·10): de quién es la IP y qué se le dice al
 * que se pasa.
 *
 * La cadena es Caddy → panel → API. Caddy es la única puerta y no confía en el
 * navegador: pisa el `X-Forwarded-For` con la IP que ve. El panel le manda a la
 * API solo esa IP (`clientIpFromForwardedFor`, en `@tienda3d/shared`). La API
 * la cree solo si el pedido le llega de la red interna, y de un único salto:
 * lo de más a la izquierda del encabezado no cuenta, y desde una dirección
 * pública el encabezado se ignora.
 */

/** Loopback, redes privadas y link-local: las de Docker Compose y las de la máquina. */
const INTERNAL = new BlockList();
INTERNAL.addSubnet('127.0.0.0', 8, 'ipv4');
INTERNAL.addSubnet('10.0.0.0', 8, 'ipv4');
INTERNAL.addSubnet('172.16.0.0', 12, 'ipv4');
INTERNAL.addSubnet('192.168.0.0', 16, 'ipv4');
INTERNAL.addSubnet('169.254.0.0', 16, 'ipv4');
INTERNAL.addAddress('::1', 'ipv6');
INTERNAL.addSubnet('fc00::', 7, 'ipv6');
INTERNAL.addSubnet('fe80::', 10, 'ipv6');

/** Si la dirección es de la red interna. Una IPv4 escrita como IPv6 (::ffff:…) cuenta igual. */
export function isInternalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return INTERNAL.check(address, 'ipv4');
  if (family === 6) return INTERNAL.check(address, 'ipv6');
  return false;
}

/**
 * El `trust proxy` de Express: se confía en quien abrió la conexión (`hop` 0)
 * si es de la red interna, y en nadie más. Así `req.ip`, la clave del
 * throttler, es la última entrada del `X-Forwarded-For` que manda el panel, o la
 * dirección de la conexión si no vino de la red interna o no trae el encabezado
 * (el sitio y su worker, que llaman por su cuenta).
 */
export function trustInternalProxy(address: string, hop: number): boolean {
  return hop === 0 && isInternalAddress(address);
}

/** El 429 del throttler: "Demasiados intentos…" con cuánto falta, no "ThrottlerException: Too Many Requests". */
export function tooManyAttemptsMessage(secondsLeft: number): string {
  const seconds = Math.max(1, Math.ceil(secondsLeft));
  const wait =
    seconds >= 60
      ? plural(Math.ceil(seconds / 60), 'minuto', 'minutos')
      : plural(seconds, 'segundo', 'segundos');
  return `Demasiados intentos seguidos. Esperá ${wait} y volvé a probar.`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
