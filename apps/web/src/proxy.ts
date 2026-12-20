import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { clientIpFromForwardedFor } from '@tienda3d/shared';

const ACCESS_COOKIE = 'plastik_access';
const REFRESH_COOKIE = 'plastik_refresh';
const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? 'http://api:3001';
/** Refresh proactively when less than this many seconds are left on the access. */
const REFRESH_THRESHOLD_SECONDS = 60;

/**
 * Rutas que NO requieren sesión. Todo lo demás pasa por el refresco proactivo.
 *
 * Antes era una lista de rutas protegidas, y las secciones que se agregaban
 * después (/clientes, /categorias, /reportes) quedaban afuera: con el access
 * token vencido mandaban al login aunque el refresh siguiera vigente.
 */
const PUBLIC_PATHS = ['/login'];

function redirectToLogin(req: NextRequest, pathname: string) {
  const url = req.nextUrl.clone();
  url.pathname = '/login';
  url.searchParams.set('next', pathname);
  return NextResponse.redirect(url);
}

/** Read the `exp` claim without validating signature — just to decide whether to refresh. */
function readExp(jwt: string): number | null {
  try {
    const [, payload] = jwt.split('.');
    if (!payload) return null;
    // Edge runtime: atob is global; pad base64url for atob compatibility.
    const padded = payload
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(payload.length + ((4 - (payload.length % 4)) % 4), '=');
    const json = atob(padded);
    const parsed = JSON.parse(json) as { exp?: number };
    return typeof parsed.exp === 'number' ? parsed.exp : null;
  } catch {
    return null;
  }
}

/** `nombre → valor` de cada Set-Cookie que devolvió la API. */
function freshCookies(setCookies: string[]): Map<string, string> {
  const fresh = new Map<string, string>();
  for (const cookie of setCookies) {
    const [pair = ''] = cookie.split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) fresh.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
  }
  return fresh;
}

/** Cabeceras del request con las cookies reemplazadas por las nuevas. */
function withCookies(req: NextRequest, fresh: Map<string, string>): Headers {
  const cookies = new Map(req.cookies.getAll().map((c) => [c.name, c.value]));
  for (const [name, value] of fresh) cookies.set(name, value);
  const headers = new Headers(req.headers);
  headers.set('cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '));
  return headers;
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const requiresAuth = !PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (!requiresAuth) return NextResponse.next();

  const access = req.cookies.get(ACCESS_COOKIE)?.value;
  const refresh = req.cookies.get(REFRESH_COOKIE)?.value;

  if (!access && !refresh) return redirectToLogin(req, pathname);

  const now = Math.floor(Date.now() / 1000);
  const exp = access ? readExp(access) : null;
  const accessExpiredOrNear = !access || !exp || exp - now < REFRESH_THRESHOLD_SECONDS;

  if (accessExpiredOrNear && refresh) {
    try {
      // El límite de renovaciones por minuto cuenta a cada persona, no al
      // panel (F27·10, ver app/api/[...path]/route.ts).
      const clientIp = clientIpFromForwardedFor(req.headers.get('x-forwarded-for'));
      const apiRes = await fetch(`${API_INTERNAL_URL}/api/auth/refresh`, {
        method: 'POST',
        headers: {
          cookie: `${REFRESH_COOKIE}=${refresh}`,
          ...(clientIp ? { 'x-forwarded-for': clientIp } : {}),
        },
      });
      if (apiRes.ok) {
        const setCookies = apiRes.headers.getSetCookie();
        // La página se renderiza en ESTE request: tiene que ver las cookies
        // nuevas, no las vencidas que mandó el navegador. Sin esto, con el
        // access ya vencido, la página volvía a fallar y mandaba al login.
        const res = NextResponse.next({
          request: { headers: withCookies(req, freshCookies(setCookies)) },
        });
        for (const cookie of setCookies) {
          res.headers.append('set-cookie', cookie);
        }
        return res;
      }
    } catch {
      // Network or API down — fall through to login redirect below.
    }
    return redirectToLogin(req, pathname);
  }

  // Access still valid (or no refresh available — let render fail then proxy will redirect).
  if (!access) return redirectToLogin(req, pathname);
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
