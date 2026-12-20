import { NextRequest, NextResponse } from 'next/server';
import { clientIpFromForwardedFor } from '@tienda3d/shared';

const API_BASE = process.env.API_INTERNAL_URL ?? 'http://api:3001';
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'host',
  // Node fetch auto-decompresses responses but the original encoding/length
  // headers stick around in apiRes.headers — forwarding them to the browser
  // makes it try to decompress an already-decoded body.
  'content-encoding',
  'content-length',
]);

/**
 * Cabeceras de reenvío que NUNCA se propagan tal como llegan.
 *
 * `fetch` de Node no agrega su propio `x-forwarded-for`, así que el valor que
 * mandaba el navegador llegaba tal cual a Express, que lo toma como `req.ip`:
 * rotándolo se evadía el límite de 10 intentos por minuto de /auth/login. En su
 * lugar el panel manda solo la IP de quien entra (F27·10), la última entrada
 * del `x-forwarded-for` que puso Caddy (`clientIpFromForwardedFor`); la API la
 * acepta solo de un salto de la red interna (`trustInternalProxy`).
 */
const CLIENT_SPOOFABLE = new Set([
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-real-ip',
  'forwarded',
]);

async function proxy(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  // La API de integración solo la llama el sitio por la red interna (F11·1):
  // desde el panel ni existe.
  // Primer segmento con contenido: "//integrations" no lo esquiva.
  if (path.find(Boolean)?.toLowerCase() === 'integrations') {
    return NextResponse.json({ message: 'No encontrado' }, { status: 404 });
  }
  const target = `${API_BASE}/api/${path.join('/')}${req.nextUrl.search}`;

  const headers = new Headers();
  req.headers.forEach((value, key) => {
    const name = key.toLowerCase();
    if (HOP_BY_HOP.has(name) || CLIENT_SPOOFABLE.has(name)) return;
    headers.set(key, value);
  });
  // Id para seguir el request en los logs de la API. Si el navegador (o un
  // proxy delante) no manda uno, lo genera el panel. La API lo valida.
  if (!headers.has('x-request-id')) headers.set('x-request-id', crypto.randomUUID());
  // El límite por IP de la API cuenta a quien entra, no al contenedor del panel.
  const clientIp = clientIpFromForwardedFor(req.headers.get('x-forwarded-for'));
  if (clientIp) headers.set('x-forwarded-for', clientIp);

  const init: RequestInit = {
    method: req.method,
    headers,
    redirect: 'manual',
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = await req.arrayBuffer();
  }

  const apiRes = await fetch(target, init);
  const resHeaders = new Headers();
  apiRes.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    if (!HOP_BY_HOP.has(key.toLowerCase())) resHeaders.set(key, value);
  });
  for (const cookie of apiRes.headers.getSetCookie()) {
    resHeaders.append('set-cookie', cookie);
  }

  const body = apiRes.status === 204 ? null : await apiRes.arrayBuffer();
  return new NextResponse(body, { status: apiRes.status, headers: resHeaders });
}

export {
  proxy as GET,
  proxy as POST,
  proxy as PUT,
  proxy as PATCH,
  proxy as DELETE,
  proxy as OPTIONS,
};
