/**
 * La IP de quien entra al panel, para que la API cuente los intentos de cada
 * persona y no los de todo el taller juntos (F27·10).
 *
 * El panel solo se alcanza por Caddy, que no confía en el navegador: descarta el
 * `X-Forwarded-For` que llega de afuera y pone la IP que ve. Next lo conserva y,
 * si no vino ninguno, pone la IP del socket. Se toma la última entrada, la del
 * salto más cercano: aunque un proxy de adelante sumara a la lista lo que mandó
 * el navegador, lo de la izquierda no se usa. El panel manda a la API solo esta
 * IP, sin nada más del encabezado original.
 *
 * Devuelve `null` si no hay encabezado o la última entrada no es una IP: el
 * panel no reenvía nada y la API cuenta la del contenedor del panel.
 */
export function clientIpFromForwardedFor(header: string | null | undefined): string | null {
  if (!header) return null;
  const last = header.split(',').pop()?.trim().toLowerCase() ?? '';
  // Una IPv4 que llega como IPv6 (::ffff:1.2.3.4) es la misma persona.
  const ip = last.startsWith('::ffff:') && IPV4.test(last.slice(7)) ? last.slice(7) : last;
  return IPV4.test(ip) || isIpv6(ip) ? ip : null;
}

const OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4 = new RegExp(`^${OCTET}(\\.${OCTET}){3}$`);
const HEXTET = /^[0-9a-f]{1,4}$/;

/** IPv6 en cualquiera de sus formas (con `::` y con una IPv4 al final), sin zona ni puerto. */
function isIpv6(value: string): boolean {
  if (!value.includes(':') || value.length > 45) return false;
  let text = value;
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (!IPV4.test(tail)) return false;
    // Una IPv4 al final ocupa dos grupos.
    text = `${text.slice(0, lastColon + 1)}0:0`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return false;
  const groups = halves.map((half) => (half === '' ? [] : half.split(':')));
  const all = groups.flat();
  if (!all.every((group) => HEXTET.test(group))) return false;
  return halves.length === 2 ? all.length < 8 : all.length === 8;
}
