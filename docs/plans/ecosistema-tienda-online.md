# Plan: Ecosistema Tienda Plastik — sistema de gestión + tienda online

> Plan vivo. Marcar tareas con `[x]` a medida que se avanza. Cada fase tiene su bloque
> **Verificación**: no se pasa a la siguiente hasta que esté en verde. Al cerrar una fase, sumar
> una línea a la **Bitácora** (§9).
>
> **Última actualización:** 2026-10-29 · **Alcance:** `tienda3d/` (este repo),
> `tienda-plastik-page/storefront/` y un repo nuevo de infraestructura (D1).

---

## Índice

0. [Convenciones](#0-convenciones)
1. [Objetivo y resultado final](#1-objetivo-y-resultado-final)
2. [Decisiones tomadas](#2-decisiones-tomadas)
3. [Decisiones](#3-decisiones)
4. [Relevamiento](#4-relevamiento)
5. [Arquitectura objetivo](#5-arquitectura-objetivo)
6. [Fases](#6-fases)
7. [Riesgos](#7-riesgos)
8. [Fuera de alcance](#8-fuera-de-alcance)
9. [Bitácora](#9-bitácora)

---

## 0. Convenciones

| Ítem                    | Convención                                                                                                                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IDs                     | `F<fase>·<n>` (por ejemplo `F5·3`). No se reutilizan: una tarea descartada se tacha con su motivo.                                                                                                                                                                                          |
| Repos                   | **[t3d]** = `tienda3d` · **[sf]** = `tienda-plastik-page` (código en `storefront/`) · **[infra]** = repo nuevo `tienda-plastik-infra` (D1).                                                                                                                                                 |
| Rutas                   | Relativas a la raíz de cada repo. En [sf], relativas a `storefront/`.                                                                                                                                                                                                                       |
| Ramas                   | `feat/<id>-<slug>` (por ejemplo `feat/f5-3-colores`) desde la rama por defecto de cada repo: `unificacion` en [t3d] y [sf] mientras dure la unificación, `main` en [infra]. Cada tarea entra por un PR que la cierra (ver el tablero, `.claude/tablero.md`).                                |
| Commits                 | Estilo de cada repo: [t3d] `feat(scope): …`; [sf] mensaje en español. Incluir el ID: `Cierra F5·3.`                                                                                                                                                                                         |
| Verificación mínima     | [t3d] `pnpm typecheck && pnpm test && pnpm test:int` · [sf] `pnpm typecheck && pnpm lint && pnpm test` (+ `pnpm test:e2e` donde se indique).                                                                                                                                                |
| Verificación automática | **Sin GitHub Actions.** Corre en hooks locales con lefthook: `pre-commit` (gitleaks sobre lo que se commitea + formato y lint de los archivos tocados) y `pre-push` (typecheck + tests unitarios). `pnpm verify` corre todo, integración incluida, y es obligatorio antes de mergear un PR. |
| Estimaciones            | Rangos en horas **propuestos**, incluyen definir cómo se hace. Confirmarlos o corregirlos antes de arrancar cada fase.                                                                                                                                                                      |
| Base de datos           | Nunca resetear una base con datos sin preguntar. Cambios de esquema siempre por migración.                                                                                                                                                                                                  |

---

## 1. Objetivo y resultado final

**Resultado final:** un **sistema de gestión** (tienda3d) que suma la gestión del ecommerce, y un
**sitio web** (storefront) que muestra los productos y recibe los pedidos.

**Objetivo de infraestructura:** todo corriendo con Docker en **una EC2** y, a largo plazo, la base
en **RDS**. **Antes de evaluar el despliegue**, el ecosistema completo tiene que funcionar y
probarse en local (fases F0–F16). F17–F20 se encaran solo si el resultado de F16 es "sí".

**Cuándo está listo para evaluar el despliegue (fin de F16):**

- El admin de tienda3d publica, edita y oculta productos web desde el sistema, y el sitio lo refleja
  en segundos.
- El sitio lee el catálogo con un usuario de base que **solo** puede leer vistas de lo publicado.
- Un cliente se registra, verifica su email, compra y consulta sus compras en "Mi cuenta".
- Cada pedido queda guardado en el sitio y registrado en el sistema, donde el admin lo gestiona; el
  cliente ve los cambios de estado y recibe los mails.
- No hay secretos en el código, en las imágenes ni en variables de entorno; todo se puede rotar.
- El backup y la restauración de todo el ecosistema están probados.

---

## 2. Decisiones tomadas

Definidas por Pablo el 2026-10-26.

| ID  | Decisión                                                                                                                                                                                  | Consecuencia en el plan                                                                                             |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| T1  | El panel del ecommerce vive en tienda3d y es para el rol **`admin` existente**. No se crean roles ni usuarios nuevos.                                                                     | Permisos `ecommerce:*` solo para `admin` (F4).                                                                      |
| T2  | Toda la información de productos sale de **una sola base: la de tienda3d**.                                                                                                               | El storefront deja de tener catálogo propio (F12).                                                                  |
| T3  | El sitio lee el catálogo con un **usuario de solo lectura** limitado a lo que necesita.                                                                                                   | Esquema `storefront_v1` con vistas + rol `storefront_reader` (F10).                                                 |
| T4  | El sitio **guarda los datos de cada compra** en su base y **notifica al sistema**, que registra los pedidos que entran por la tienda.                                                     | El storefront conserva una base propia (clientes y pedidos) con escritura solo ahí; integración por API (F11, F14). |
| T5  | El **precio publicado** es el **precio de Venta Directa a cliente normal**.                                                                                                               | Proyección automática del precio (F7). Sin precios cargados a mano.                                                 |
| T6  | Para comprar hay que **crear una cuenta o iniciar sesión** como cliente normal. Sin cuenta no se compra. La cuenta guarda todas las compras.                                              | Cuentas de cliente en el storefront (F13).                                                                          |
| T7  | Un **producto web** puede agrupar **más de un producto del sistema** para indicar sus variantes.                                                                                          | Modelo "publicación" con miembros (F5).                                                                             |
| T8  | Los **colores** de cada producto web se eligen de los colores de filamento que existen en el sistema **para el filamento que usa**: la web puede mostrar 2 aunque se pueda imprimir en 5. | Opción de color por línea de filamento con subconjunto elegido (F5·3).                                              |
| T9  | Las **imágenes** se guardan en un **volumen Docker**, también en producción.                                                                                                              | Almacenamiento en disco con puerto intercambiable (F6).                                                             |
| T10 | Destino: **EC2 con Docker**; a largo plazo **RDS**. Primero, probar todo en local.                                                                                                        | F3 replica la topología de producción en local; F17–F18 son evaluación.                                             |
| T11 | **Mercado Pago** se conecta más adelante. Los secretos tienen que seguir **los mejores estándares**, con herramientas **gratuitas**.                                                      | F1 y §5.8; MP queda en F19.                                                                                         |

**Cómo se aplica T6 (con D4):** "usuario de cliente normal" es una **cuenta de cliente del sitio**,
no un usuario del sistema de gestión, así que no se incorporan usuarios a tienda3d (T1). El sistema
registra a cada comprador como **cliente** (`Customer` tipo `STANDARD`, origen web).

---

## 3. Decisiones

Definidas por Pablo el 2026-10-27. Las tareas del plan ya están escritas con estas respuestas.

| ID  | Pregunta                                                                                                        | Definición                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Tareas afectadas         |
| --- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| D1  | ¿Dónde vive la orquestación del ecosistema (compose conjunto, Caddy, scripts de secretos, backup y despliegue)? | Repo nuevo **`ortega-pablo/tienda-plastik-infra`** (privado) en la carpeta madre. Los dos repos de apps siguen independientes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | F1, F3, F16, F17         |
| D2  | ¿Cuándo registra el sitio cada pedido en el sistema?                                                            | **En el momento de comprar**: llamada a la API con idempotencia; el sistema valida el precio y reserva stock. Si no responde, el sitio no toma el pedido y lo avisa. Los cambios siguientes viajan como eventos con reintento.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | F14·3                    |
| D3  | ¿La web aplica las escalas de Venta Directa por cantidad?                                                       | **No**: precio unitario de cantidad 1 para cualquier cantidad.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | F7, F12·6, F14·3         |
| D4  | ¿Cómo ve el sistema a los compradores de la web?                                                                | **Como clientes del sistema**: `Customer` tipo `STANDARD`, con `source = WEB` y `externalId` = id de la cuenta del sitio. Aparecen en Clientes junto a los B2B, con un filtro por origen. Si el email ya es de un cliente existente, los pedidos web se vinculan a ese cliente en lugar de crear otro. **El precio web es siempre el publicado**: nunca se aplican los flags ni el markup propio del cliente.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | F13·8, F14·2, F14·8, F15 |
| D5  | ¿Hay que verificar el email antes de comprar?                                                                   | **Sí**: link de un solo uso válido 24 h.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | F13·2, F13·6             |
| D6  | ¿Se permiten opciones informativas sin producto del sistema detrás ("Tipo de hoja: Cuadro/Punto")?              | **Sí**, sin impacto en el precio.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | F5·4, F9·2               |
| D7  | ¿Cómo se paga hasta que esté Mercado Pago?                                                                      | **Transferencia** con confirmación manual del admin en el panel. En local, además, el pago **simulado**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | F14·4                    |
| D9  | ¿Cómo se maneja el stock de la tienda?                                                                          | **Por variante**: a pedido (con plazo y máximo por compra) o stock de producto terminado cargado a mano, que la compra descuenta. La orden de producción se genera a mano desde el pedido.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | F5·5, F14·3              |
| D10 | ¿Quién manda los mails?                                                                                         | **Solo el sitio**. El sistema avisa los cambios al sitio y el sitio escribe al cliente. El proveedor de producción se elige en F17.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | F13, F14·9               |
| D13 | ¿Las categorías de la tienda van aparte de las del sistema (que definen el markup)?                             | **Aparte**: categorías de la tienda propias; un producto web puede estar en varias.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | F5·6, F8·5               |
| D14 | ¿Un producto del sistema puede estar en más de una publicación web?                                             | **No**, en una sola.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | F5·2                     |
| D15 | ¿Cómo se arma el SKU de cada variante web?                                                                      | **`PTK-PROD-NNNNNN-VNN`**: el SKU del producto del sistema más un sufijo de variante. El SKU de WooCommerce se guarda como referencia (`legacySku`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | F5·5, F9·2               |
| D16 | ¿Las solicitudes de personalización piden cuenta?                                                               | **Sí**: se envían desde la cuenta del cliente, quedan vinculadas a su `Customer` en el sistema y el cliente ve su estado en Mi cuenta.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | F15                      |
| D17 | ¿Dónde se guardan los secretos en EC2?                                                                          | **AWS Systems Manager Parameter Store** (`SecureString` estándar), leídos con el rol IAM de la instancia hacia tmpfs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | F17·3                    |
| D18 | ¿Cómo ven los clientes B2B (mayorista, consignación, especial) su catálogo con sus precios?                     | **En la tienda, en Mi cuenta**, no en el panel (que queda cerrado, D8). Con la casilla "Catálogo en la tienda" de la ficha, la cuenta del sitio vinculada por email (D4) ve su catálogo: precio de Venta Directa **con factura** por escala, colores por pieza y, el mayorista, su compromiso del mes. Puede **mandar un pedido**, que entra al panel como cotización enviada con los precios que calcula el sistema y se paga **solo en efectivo, al retirar** (D19). Mail a la tienda al llegar y al cliente al responderse, y contador en el panel. No cambia D4: la compra de la tienda sigue con el precio publicado. Definida el 2026-10-29; va **antes del despliegue**.                                                                                                                                                                                                                                                       | F21                      |
| D19 | ¿Con qué medios cobra la tienda y cómo se protege de estafas?                                                   | **Efectivo en el local** (solo con retiro, al mismo precio publicado), **transferencia**, **Mercado Pago** (Checkout Pro), **MODO** (SDK v2, sobre un procesador compatible) y **Go Cuotas** (API Redirect V1). Cada medio se prende o apaga con un **switch en los ajustes del panel** y solo se puede prender con sus credenciales cargadas. Los pedidos mayoristas (F21) se pagan solo en efectivo, con el precio con factura (D18). Un pedido sin pagar en efectivo o por transferencia **vence a las 48 h**. Controles antifraude por amenaza en `docs/seguridad-pagos.md` [sf]. Se integra **antes del despliegue**; las credenciales de prueba se cargan al final. Amplía D7. Definida el 2026-10-29. **MODO y Go Cuotas quedan hechos y apagados, sin conectar** (Pablo, 2026-11-01): no se piden sus altas ni se cargan sus credenciales, ni de prueba ni de producción, y sus switches no se pueden prender sin ellas (§8). | F21, F22, F19            |
| D20 | ¿Cómo se frenan los bots en las acciones humanas de la tienda?                                                  | **Cloudflare Turnstile**, validado siempre en el servidor, en el registro, el reenvío de la verificación, la recuperación de la contraseña, la solicitud de personalización, la compra y el pedido mayorista; en el ingreso, después de 3 intentos fallidos. Se suma a los límites por IP. Si Turnstile no responde, la acción no corre. En local y en las e2e, sus claves de prueba públicas. Definida el 2026-10-29.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | F22·9, F19               |
| D21 | ¿Se guarda la IP desde la que se hizo cada compra?                                                              | **Sí**, en el pedido del sitio, como evidencia ante un contracargo y con aviso en la política de privacidad. Solo sale del sitio en la alerta de contracargo y se borra a los 12 meses. Definida el 2026-11-01.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | F22                      |
| D22 | ¿Qué le falta a la tienda para cumplir con el consumidor y quién valida los textos?                             | **Una fase propia (F23), antes del despliegue.** No va una "política de responsabilidad": ante un consumidor, un descargo no limita la responsabilidad por daños (art. 37, Ley 24.240). Todo texto legal, para consumidores o para clientes B2B, es un **borrador que validan los dueños**; la tienda no tiene estudio jurídico ni contador. La situación eléctrica de las lámparas queda afuera: se venden igual y los textos no tocan el tema. Contacto de la tienda: Pehuajó 1705, Godoy Cruz, Mendoza, con el mail como canal. Definida el 2026-11-01.                                                                                                                                                                                                                                                                                                                                                                            | F23                      |
| D23 | ¿Cómo prueban los dueños la tienda antes del despliegue?                                                        | **Por un túnel rápido de Cloudflare** desde esta Mac (`make tunel`): la tienda, el panel y el correo de prueba, todo con usuario y contraseña, y el pago simulado habilitado por un modo demo que solo vale en `*.trycloudflare.com`. La URL cambia cada vez que se levanta. Definida el 2026-11-10.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | F16                      |
| D24 | ¿Cómo se cotiza un llavero?                                                                                     | **El personalizado, por tandas y sueltos** (F24): las tandas completas al precio de tanda de la escala de la cantidad total y el resto al precio individual de 1-4; armado y gestión siempre por unidad y el diseño una sola vez. El cliente ve un solo renglón; el desglose es del admin. **El de catálogo, como cualquier producto**, con el markup de su categoría: se saca el tipo llavero de producto. Definida el 2026-12-12.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | F24                      |

**Siguen abiertas** (no bloquean empezar):

| ID  | Pregunta                                               | Propuesta                                                                                                                                                                                                                                                                                                                                                                                   | Se define en                      |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| D8  | En EC2, ¿el panel de gestión queda abierto a internet? | Con una capa extra gratuita: Cloudflare Access o Tailscale.                                                                                                                                                                                                                                                                                                                                 | F17                               |
| D11 | ¿EC2 ARM (Graviton) o x86?                             | Según las mediciones de F16·4. ARM es más barato; `argon2` y `sharp` tienen binarios para arm64, pero las imágenes hay que construirlas para esa arquitectura.                                                                                                                                                                                                                              | F16·4                             |
| D12 | Conciliación del catálogo actual con la dueña (§4.8).  | **Definida 2026-10-28** ([anexo](anexos/F0-5-conciliacion-catalogo.md)): los colores se amplían en el sistema y la tienda solo ofrece los que existen ahí; precios OK; los productos nuevos los publica la dueña desde el sistema; las diferencias (TPK/PTK, Noche/Día, Riso, 380/390) se concilian al final contra un dump de la base real, porque la de este equipo no es la del sistema. | F9·1–F9·2 en local; F9·3 al final |

---

## 4. Relevamiento

Relevamiento del 2026-10-26 sobre el código de los dos repos y la base local en uso de tienda3d.

### 4.1 Mapa actual

|            | tienda3d (sistema de gestión)                                                                                                                                                                                                  | storefront (sitio web)                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Repo       | `ortega-pablo/tienda3d` (privado)                                                                                                                                                                                              | `ortega-pablo/tienda-plastik-page` (privado), código en `storefront/`                                  |
| Stack      | Next.js 16.0.0 + React 19 (web) · NestJS 11 + Prisma 6.19.3 + Zod (API) · PostgreSQL 16 · monorepo pnpm (`apps/api`, `apps/web`, `packages/shared`)                                                                            | Next.js 16.4.3 (App Router, Cache Components, Server Actions) · Prisma 7 + PostgreSQL 16 · Tailwind v4 |
| Corre      | Docker Compose local en el taller: web `:3000`, API `:3001`, Postgres `:5432`                                                                                                                                                  | Docker Compose: tienda `:3100`, Postgres `:5442`, Mailpit `:8026`                                      |
| Rama       | `fix/auditoria-correcciones`: 1 commit adelante de su remoto, 69 sobre `main` (que tiene 8 commits; la base real es `develop`). Rename sin commitear de `docs/FUNCIONALIDADES.md` → `docs/funcionalidades-sistema-gestion.md`. | `main` = `origin/main` (756f467), limpio. Tag `wordpress-final` con el WordPress.                      |
| Tests      | ~121 unitarios (12 archivos) · ~20 de integración contra Postgres real (5 archivos) · sin e2e · **sin CI**                                                                                                                     | 61 unitarios (Vitest) · 18 e2e (Playwright, escritorio + celular) · sin CI                             |
| Producción | No tiene: corre en la PC del taller                                                                                                                                                                                            | No tiene: el sitio público sigue siendo el WordPress en Hostinger                                      |

### 4.2 tienda3d — plataforma

**Arranque** (`apps/api/src/main.ts`):

- Helmet sin CSP, `compression`, `cookieParser`, límite JSON y urlencoded de `1mb`.
- CORS por `CORS_ORIGIN` con `credentials: true`; prefijo global `api`; `trust proxy` 1.
- Guard global `JwtAuthGuard` (`@Public` lo saltea).
- Rate limit con `@nestjs/throttler` v6 en memoria, por IP: 120/60 s por defecto, login 10/min, refresh 30/min (`app.module.ts:44-47`, `auth.controller.ts:40,53`).
- `GET /api/health` público, con `SELECT 1`, uptime y versión.

**Configuración:**

- `ConfigModule.forRoot` **sin esquema de validación**. En Docker las variables vienen del `environment:` del compose, interpolado desde el `.env` de la raíz.
- `assertSecrets` (`common/config/validate-secrets.ts`) solo revisa `JWT_SECRET` y `REFRESH_SECRET`: que no falten, que no sean de ejemplo, que tengan ≥32 caracteres y que no sean iguales. En producción corta el arranque; en el resto avisa.
- **No revisa** la clave de la base ni `SEED_ADMIN_PASSWORD`.
- Variables que lee la API: `NODE_ENV`, `PORT`, `CORS_ORIGIN`, `JWT_SECRET`, `JWT_EXPIRES_IN` (15m), `REFRESH_SECRET`, `REFRESH_EXPIRES_IN` (7d), `DATABASE_URL`, `BRAND_LOGO_PATH`, `INTEGRATION_{MELI,ARCA,WHATSAPP}_ENABLED` y sus credenciales, y `SEED_ADMIN_{EMAIL,PASSWORD}`.
- La web lee solo `API_INTERNAL_URL` (por defecto `http://api:3001`).

**Auth:**

- Cookies `plastik_access` / `plastik_refresh`: `httpOnly` y `SameSite=Lax`. `Secure` **solo si `NODE_ENV=production`**.
- Access JWT HS256 de 15 min con `permissions[]` en el payload, sin consulta a la base por request: un cambio de rol tarda hasta 15 min en aplicarse.
- Refresh de 7 días, rotado; se guarda su hash SHA-256 en `refresh_tokens`.
- Bloqueo de cuenta: 8 intentos fallidos → 15 min. Contraseñas con `argon2` y parámetros por defecto.
- La web hace de proxy de todo `/api/*` hacia la API (`apps/web/src/app/api/[...path]/route.ts`): limpia `x-forwarded-*` y pasa el cuerpo crudo (`arrayBuffer`), así que **soporta multipart**.

**RBAC:**

- 29 permisos en `apps/api/prisma/seed.ts:15-57`, más 3 `portal:*`.
- `admin` recibe **todo** el array `PERMISSIONS` (`seed.ts:128`). `operator` recibe todo menos una lista. `viewer` recibe **todas las claves `:read`**: un `ecommerce:read` nuevo le llegaría al viewer si no se excluye.
- El seed **no corre solo**: los permisos nuevos llegan a una base existente por **INSERT en una migración** (patrón ya usado en `20260508000000_categories` y `20260508010000_customers`).
- `PermissionsGuard` exige **todas** las claves de `@Permissions(...)` y se aplica por controller.
- El test `common/security/route-permissions.spec.ts` recorre los controllers y exige tres cosas: permiso en toda ruta no pública, ninguna escritura protegida solo con `:read`, y toda clave declarada en `seed.ts`.
- En la web, `nav.ts` muestra un ítem si el usuario tiene **alguno** de sus permisos.

**Datos y operación:**

- La API se conecta con el **superusuario/dueño** de Postgres (`POSTGRES_USER`). No hay `CREATE ROLE` ni `GRANT` en ningún lado.
- `prisma migrate deploy` corre en el CMD del contenedor de la API, antes de arrancar.
- Hay 29 migraciones; algunas solo SQL, como el índice único parcial de `20260821030000_one_current_price_per_material`.
- Backup: `POST /api/admin/backup` (`parameter:write`) hace `pg_dump` y lo descarga; `scripts/backup-db.sh` guarda en iCloud y conserva 30. No hay endpoint de restauración.

**Lo que no hay** (impacta este plan):

- Subida de archivos: `Product.imageUrl` y `Material.imageUrl` son un texto URL que **ninguna pantalla muestra**.
- Mailer.
- Webhooks entrantes, API keys, HMAC y cliente HTTP saliente. Las integraciones MELI/ARCA/WhatsApp son stubs.
- Cola de trabajos: hay `@nestjs/schedule`, con un único cron mensual (`customers/customer-cron.service.ts:65`).
- Request id y CI.

**Docker:**

- API en `node:20-alpine` con `tini`, `postgresql16-client` y usuario `nestjs` (uid 1001); copia todo `node_modules`, incluidas las devDependencies.
- Web en Next standalone, usuario `nextjs` (1001). **Su imagen de producción no compila (F-30)**.
- El compose publica `5432`, `3001` y `3000` en **todas las interfaces**. Red `tienda3d_net`, volumen `db_data`, sin `secrets:`.

**Logs y errores:**

- `nestjs-pino`, que redacta `authorization` y `cookie`.
- Contrato de errores `{code, message, details?, path, timestamp}`, con códigos de `packages/shared/src/errors.ts`.

### 4.3 tienda3d — catálogo y precios

**Producto** (`apps/api/src/modules/products/`):

- SKU `PTK-PROD-NNNNNN` de la secuencia `product_sku_seq`, inmutable. El comentario `-V01` de `products.service.ts:414` **no está implementado**: no hay variantes. Cada tamaño es un producto distinto con su SKU y su precio.
- `kind`: STANDARD o KEYCHAIN, inmutable. Los llaveros tienen piezas `INDIVIDUAL` y `BATCH`.
- Las piezas tienen `defaultFilamentId`. El editor solo ofrece filamentos padre, y en la práctica todas apuntan a una **línea** de filamento; el color se elige al fabricar.
- Endpoints: `GET /products`, `GET/PUT/DELETE /products/:id`, `GET /products/:id/{cost,prices,keychain-costs}`, `POST /products`. Los schemas zod están **dentro del controller**, no en `packages/shared`.

**Problemas del PUT de producto** (afectan la publicación web):

- `isActive: input.isActive ?? true` (`products.service.ts:295`): **omitir el campo reactiva un producto archivado**.
- Si `channels` viene vacío, `resolveChannels` **vuelve a habilitar Venta Directa** y Efectivo (`:373-387`).
- La respuesta devuelve `notes` aunque el usuario no tenga `parameter:write` (`:348`).
- **Borra y recrea las piezas en cada guardado** (`:304-317`), así que los IDs de pieza cambian. Hoy nada puede referenciar una pieza de forma estable.

**Precio de Venta Directa a cliente normal, cantidad 1** (T5):

- La entrada es `PricingService.forProduct(productId)` (`pricing/pricing.service.ts:71`), la misma que usa el panel de precios del editor (`GET /products/:id/prices`).
- Hay que tomar el bloque `channelSlug === 'directa'`: `base.finalPrice` si no hay escalas, o el `finalPrice` del tier con `minQty = 1`. Para KEYCHAIN, `forKeychainProduct` (`:191`) devuelve tiers: se toma la banda 1–4.
- Fórmula (`pricing.engine.ts:59-86`): `finalPrice = ceil50( (fab × (1 + markup%) + otrosInsumos) / (1 − comisión% − régimen%) × IVA )`, donde `fab` es (filamento + máquina + mano de obra + marketing/unidades) × (1 + contingencia% + reinversión%).
- Valores hoy en la base: comisión de venta directa `6.5`, régimen `4`, `iva_pct` `21`. El IVA **no se aplica**, porque Directa es `SIMPLE` sin `appliesIva`. Redondeo `price_rounding_step = 50`, que es **siempre hacia arriba** (`pricing/round-price.ts`).
- El markup sale de `CategoryPriceTier` (categoría × canal), con herencia del padre, y si no hay escalas, de `baseMarkupPct`. Cliente normal = `customerId = null` → perfil vacío: sin descuentos ni markup propio.

**Ambigüedades del precio, resueltas en F7:**

- Si un producto **no tiene markup en ningún nivel**, `forProduct` no devuelve precio (`base = null`), mientras que las cotizaciones caen a markup 0. La web usa `forProduct` y **no publica sin precio**.
- `forProduct` no devuelve el bloque de Directa si el canal está deshabilitado para el producto; las cotizaciones lo ignoran. La web exige Directa habilitada.
- Un `Customer` persistido de tipo STANDARD puede tener flags o markup propio. El precio web es siempre el de `customerId = null`.

**Escrituras que cambian el precio de un producto** (disparan el recálculo de F7·2):

- `PUT`/`DELETE /products/:id`.
- `PATCH /materials/:id` (desperdicio, reposición, unidad) y los precios de insumo: `POST /materials/:id/prices` con `setCurrent`, `PATCH …/prices/:priceId/current` y `DELETE …/prices/:priceId`.
- `PATCH /parameters`.
- Máquinas: `POST`/`PATCH /machines/:id`, `PATCH …/activate`, `DELETE`.
- `PATCH /categories/:id` y `PUT /categories/:id/tiers` (con cascada a hijas).
- `PATCH /channels/:id` y `PATCH /keychain-scale-tiers/:id`.
- Volver a correr el seed (pisa los canales).

**Filamentos y colores** (`materials/materials.service.ts:122-145`):

- Jerarquía de un nivel. El **padre** (línea, por ejemplo "PLA Genérico") tiene precio, densidad y desperdicio. Los **hijos** tienen `color` (obligatorio), `colorHex` (opcional) y stock.
- No hay endpoint de hijos: `GET /materials?type=FILAMENT&activeOnly=true` devuelve los padres con `children` anidados.
- **Bug:** `activeOnly` usa `z.coerce.boolean`, así que `"false"` se lee como `true` (también en categorías).
- Orden de producción: `filamentOverrides: Record<pieceId, childMaterialId>`. Es obligatorio y se valida (hijo activo de la línea) solo si el filamento de la pieza tiene hijos (`productions.service.ts:113-155`).
- **Bug:** en llaveros, el consumo y el costo de producción suman piezas INDIVIDUAL + BATCH (`:234-254`).

**Categorías:**

- Dos niveles, con `slug` único y editable, `icon` de texto y `sortOrder`; `baseMarkupPct` se hereda.
- **Definen el markup**, así que no sirven como categorías de vidriera: reordenar la web cambiaría precios.

### 4.4 tienda3d — ventas, producción, stock y clientes

**Cotizaciones:**

- `DRAFT → SENT → ACCEPTED`, con `REJECTED`/`EXPIRED` → `DRAFT`. Los cambios de estado usan `updateMany` con guarda dentro de `$transaction`; si pierde la carrera, 409.
- Códigos por `DocumentCodeService` (`common/utils/document-code.ts`): `PREFIJO-AAAA-NNNN` con `INSERT … ON CONFLICT`. El año sale del reloj del servidor, no de la hora de Argentina.
- Ninguna tarea vence las cotizaciones automáticamente.

**Producción:**

- `PLANNED → IN_PROGRESS → DONE/CANCELLED`. Al terminar descuenta insumos en una transacción (el stock puede quedar negativo, por decisión).
- **No hay vínculo** entre cotización u orden y orden de producción.

**Stock:**

- **No existe stock de producto terminado** en ningún lado: solo de insumos.
- Se usan solo los movimientos `OUT` y `ADJUSTMENT`.
- **Bugs:** el ajuste manual guarda `Math.abs(delta)` (pierde el signo), y `PATCH /materials/:id` acepta `currentStock` sin registrar un movimiento.

**Clientes:**

- Tipos `STANDARD/WHOLESALE/CONSIGNMENT/SPECIAL`, con flags de precio. `STANDARD` "no se usa en MVP".
- **Portal B2B** (`docs/plans/customer-portal.md`, 7.A–7.D): **no empezado**. Existen el rol `customer-portal`, los permisos `portal:*` y `User.customerId`; faltan tokens, guard, endpoints, mail y UI.

**Planes previos:**

- `correcciones-auditoria-2026-08.md`: 24/25 cerrados. Siguen abiertos **F-30** (la imagen de producción de la web no compila) y **F-23** (rotar `POSTGRES_PASSWORD` y `SEED_ADMIN_PASSWORD`).
- El resto de los planes está implementado, aunque varios tienen las casillas sin tildar.

### 4.5 tienda3d — panel web (patrones a seguir)

**Estructura:**

- `app/(protected)/layout.tsx` llama a `requireUser()` y monta `AppShell`.
- Sidebar en `components/nav.ts` (`NavItem {label, href, icon, permissions?}`), filtrado en `app-shell.tsx:16-24`.
- `proxy.ts` refresca el token de forma proactiva solo en `PROTECTED_PREFIX`, una lista fija a la que le faltan `/clientes`, `/categorias` y `/reportes`.

**Datos:**

- Las páginas de servidor llaman a `requirePermission(...)` y luego hacen `Promise.all` de `api<T>()` (`lib/api-server.ts`).
- Las mutaciones van por `lib/api-client.ts`, que **siempre manda JSON**: para subir archivos hace falta un `fetch` con `FormData`.
- No hay React Query ni Server Actions. Después de mutar se usa `router.refresh()`.

**Formularios:**

- `useState` + `buildPayload` + `isFormValid`. react-hook-form solo aparece en login y alta de usuario.
- Edición con `hooks/use-edit-mode.ts`, con botones "Editar", "Cancelar" y "Guardar".

**Componentes UI disponibles:**

- `button`, `card`, `input`, `label`, `checkbox`, `spinner`, `confirm-dialog`, `status-badge`.
- **Faltan** Dialog, Tabs, Switch, Select y Textarea: hoy se usan elementos nativos y overlays propios.

**Editor de producto:**

- `productos/[id]/page.tsx` renderiza `<ProductEditor>` (tarjetas apiladas, `fieldset` deshabilitado fuera de edición, panel de costo fijo a la derecha) y `<ProductPrices>`.
- El guardado es un **PUT completo**. La sección web va como **componente aparte con guardado propio** (patrón de `clientes/[id]/page.tsx:73-86`), para no acoplarla al PUT del costeo.

**Otros:**

- Colores: `/materials` devuelve los padres con `children` (`color`, `colorHex`). Para los swatches, copiar el patrón de `insumos/materials-view.tsx:426-430`.
- `packages/shared` sigue la convención `fooSchema` + `type FooDto = z.infer<…>`. Muchos DTOs están **redeclarados a mano** en la web, y los módulos nuevos tienen que usar shared.
- La web no tiene tests. Copy en español rioplatense con voseo; archivos en kebab-case.

### 4.6 tienda3d — datos reales (base local en uso, 2026-10-26)

| Dato                                 | Valor                                                                                        |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| Migraciones aplicadas                | hasta `20260821030000_one_current_price_per_material`                                        |
| Productos                            | 38, todos activos, **todos con piezas de "PLA Genérico"**                                    |
| Líneas de filamento                  | 2: "PLA Genérico", "ABS genérico"                                                            |
| **Colores de filamento**             | **1**: "PLA Genérico · Blanco" `#FFFFFF`                                                     |
| Insumos                              | 3 FILAMENT · 9 HARDWARE · 4 OTHER · 2 SHEET · 1 PACKAGING (todos con stock 0)                |
| Cotizaciones / órdenes de producción | 10 / 0                                                                                       |
| Usuarios                             | 2 (1 `admin`, 1 `operator`) · Clientes B2B: 6                                                |
| Canales                              | `directa` DIRECT_SALE · `mercadolibre` MARKETPLACE · `efectivo` CASH, todos `SIMPLE` sin IVA |
| Venta Directa deshabilitada          | en 0 productos                                                                               |

En la raíz del repo hay un volcado `tienda3d_dump_2026-07-22.sql`. Está ignorado por git y nunca se
commiteó, pero **contiene usuarios, tokens de refresco y clientes** (F0·2).

### 4.7 storefront — estado actual

**Qué hace hoy:**

- Clon del sitio con las mismas URLs que WordPress.
- Catálogo propio con variantes y stock, carrito en cookie (`tp_cart`), checkout como invitado y pagos (puerto con proveedor simulado y Mercado Pago Checkout Pro, listo pero sin credenciales).
- Pedidos, cotizaciones a medida con adjunto, mails con Nodemailer, y panel `/admin` con sesión propia.

| Pieza                                                                                                                                                                    | Destino en el plan                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Páginas públicas, diseño, `src/content/`, SEO, carrito en cookie, `domain/cart.ts`, `domain/money.ts`, `domain/rich-text.ts`, `domain/checkout.ts`, `domain/shipping.ts` | **Se quedan.**                                                                         |
| `domain/catalog.ts` (ProductView, disponibilidad, selección de variantes)                                                                                                | **Se queda**, alimentado por las vistas del sistema (F12·1).                           |
| `domain/variants.ts` (`planVariants`)                                                                                                                                    | **Se porta a tienda3d** (F5·5).                                                        |
| `domain/orders.ts` (estados y transiciones)                                                                                                                              | **Se divide**: pago en el sitio, preparación en el sistema (§5.6).                     |
| Modelos Prisma de catálogo (`Category`, `Product*`, `Variant*`), `StoreSettings`, seed de catálogo, `scripts/import-woocommerce.ts`                                      | **Se van** (F12·5). `prisma/seed/catalog.json` + `media/` alimentan la migración (F9). |
| Panel `/admin`, `AdminUser`, `AdminSession`, `server/actions/admin/*`, `server/admin/*`                                                                                  | **Se van** (F12·5); se rehacen en tienda3d (F8, F14·5, F15).                           |
| `Order`, `OrderItem`, `Payment`, `PaymentNotification`, `OrderEvent`, `QuoteRequest`                                                                                     | **Se quedan y cambian** (F14, F15).                                                    |
| `server/payments/*` (gateway, MP, simulado, reglas y firma de webhook)                                                                                                   | **Se queda**; MP se activa en F19.                                                     |
| `server/mail/*`                                                                                                                                                          | **Se queda y crece** (cuentas y estados).                                              |
| `server/storage.ts` + `/media/[...path]`                                                                                                                                 | **Se queda**, lee el volumen del sistema en solo lectura (F12·3).                      |
| `server/rate-limit.ts` (en memoria)                                                                                                                                      | **Se queda** (una sola instancia).                                                     |

**Variables actuales** (`src/server/env.ts`): `NODE_ENV`, `DATABASE_URL`, `SITE_URL`,
`UPLOADS_DIR`, `PAYMENTS_PROVIDER`, `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`,
`MP_STATEMENT_DESCRIPTOR`, `SMTP_URL`, `MAIL_FROM`, más `ADMIN_EMAIL`/`ADMIN_PASSWORD` del seed.

### 4.8 Correspondencia de catálogos (web hoy ↔ sistema)

| Producto web                          | Opciones web                         | SKU web                  | Producto(s) del sistema                     | Estado                                                          |
| ------------------------------------- | ------------------------------------ | ------------------------ | ------------------------------------------- | --------------------------------------------------------------- |
| Cuaderno Plastik A5 – Army            | Tipo de hoja                         | PTK-PROD-000026          | Cuaderno A5 — Army                          | ok                                                              |
| Cuaderno Plastik A5 – DEV             | Tipo de hoja                         | PTK-PROD-000019          | Cuaderno A5 — DEV                           | ok                                                              |
| Cuaderno Plastik A5 – Edición Arirang | Color (Blanco, Negro) × Tipo de hoja | PTK-PROD-000017          | Cuaderno A5 — Arirang BTS                   | ok                                                              |
| Cuaderno Plastik A5 – Monocromático   | Tipo de hoja × Color (7)             | **TPK**-PROD-000001      | PTK-PROD-000001 Cuaderno A5 — Monocromático | **error de tipeo en la web**                                    |
| Cuaderno Plastik A5 – Noche / Día     | Tipo de hoja                         | TPK-PROD-27              | —                                           | **no existe en el sistema** (PTK-PROD-000027 es el Cuaderno A4) |
| Cuaderno Plastik A5 – Riso            | Tipo de hoja                         | PTK-PROD-27              | —                                           | **no existe en el sistema**                                     |
| Lámpara Lana — Mesa                   | Color (Negro)                        | PTK-PROD-000006          | Lana                                        | ok                                                              |
| Lámpara Lia — Colgante                | Color (Blanco, Negro)                | PTK-PROD-000025          | Lámpara Lia — Colgante                      | ok                                                              |
| Lámpara Lina — Mesa                   | Color (4)                            | PTK-PROD-000005          | Lina                                        | ok                                                              |
| Lámpara Mila — Colgante               | Color (3)                            | PTK-PROD-000009          | Mila                                        | ok                                                              |
| Lámpara Nala — Colgante               | Color (3)                            | PTK-PROD-000010          | Nala                                        | ok                                                              |
| Lámpara Trapecio — Mesa               | Color (4) × Tamaño (280, **380**)    | PTK-PROD-000003, -000004 | Trapecio 280, Trapecio **390**              | **380 vs 390**                                                  |
| Lámpara Vera — Mesa                   | Color (5)                            | PTK-PROD-000002          | Vera R                                      | ok                                                              |

Totales web: 13 productos, 52 variantes y 64 fotos. **11 colores** con su código:

- Blanco `#ffffff` · Negro `#000000` · Perla `#f0ede8`
- Marrón `#a16958` · Vainilla `#c9b8a4` · Beige `#f9bd72`
- Verde Militar `#8a8e63` · Verde Manzana `#92b275` · Verde Oliva `#baaa5b`
- Gris carbón `#424447` · Frutilla `#f0529c`

En el sistema solo existe Blanco. Hay 25 productos del sistema que no están en la web (Tina, Clásica,
cuadernos con logo, llaveros, mates, cajas, etc.): el admin decide cuáles publicar.

**Los precios van a cambiar al aplicar T5:** los de la web hoy no son múltiplos de 50 (por ejemplo
$ 39.995,78 y $ 47.643,01 en la Trapecio). F9·3 arma el reporte de diferencias para la dueña.

### 4.9 Secretos y seguridad — hallazgos

| #   | Hallazgo                                                                                                                                                                                                                                                                                                                                                            | Severidad         | Se resuelve en   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ---------------- |
| S1  | Escaneo del **historial completo** con gitleaks: no hay secretos propios en ningún repo. En [t3d] hay 2 falsos positivos (datos de prueba en `apps/api/src/common/config/validate-secrets.spec.ts`). En [sf], los únicos hallazgos están en código de plugins de WordPress de terceros (commit `a23354bc`, hoy solo en el historial y en el tag `wordpress-final`). | Info              | F1·4 (allowlist) |
| S2  | `.env` local de [t3d] con `POSTGRES_PASSWORD` igual al valor de ejemplo y `SEED_ADMIN_PASSWORD=admin123` (F-23 parcial).                                                                                                                                                                                                                                            | Alta              | F1·5             |
| S3  | `API_NODE_ENV` local no es `production`, así que las cookies del sistema salen sin `Secure`.                                                                                                                                                                                                                                                                        | Media (local)     | F3·6, F17        |
| S4  | Volcado de la base con usuarios, tokens y clientes en la raíz del repo de [t3d].                                                                                                                                                                                                                                                                                    | Media             | F0·2             |
| S5  | Los secretos se pasan como **variables de entorno** en los dos sistemas: aparecen en `docker inspect` y en el entorno de cualquier proceso hijo (por ejemplo, el `pg_dump` del backup).                                                                                                                                                                             | Media             | F1·1, F3·6       |
| S6  | La API de [t3d] usa el **superusuario** de Postgres, y su endpoint de backup descarga la base completa, con hashes de contraseñas.                                                                                                                                                                                                                                  | Alta              | F2·6, F3·2       |
| S7  | El compose de [t3d] publica Postgres, API y web en todas las interfaces. Con `trust proxy 1`, un `X-Forwarded-For` falso esquiva el límite por IP si se le pega directo a la API.                                                                                                                                                                                   | Alta al exponerse | F3·4             |
| S8  | No hay escaneo de secretos ni CI en ningún repo.                                                                                                                                                                                                                                                                                                                    | Media             | F1·4, F2·7       |
| S9  | [sf] valida pagos simulados solo con `localhost` y exige `MP_WEBHOOK_SECRET` fuera de localhost; no lee secretos desde archivo.                                                                                                                                                                                                                                     | Info              | F1·1             |
| S10 | Los permisos van en el JWT y no se revalidan por request (ventana de 15 min).                                                                                                                                                                                                                                                                                       | Baja              | aceptado         |

### 4.10 Deuda de tienda3d que afecta este plan

| ID   | Problema                                                                         | Por qué importa acá                                                               | Tarea      |
| ---- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------- |
| F-30 | La imagen de producción de la web no compila.                                    | No se puede probar el ecosistema como en producción ni desplegarlo.               | F2·1       |
| P1   | El PUT de producto reactiva archivados, rehabilita Venta Directa y filtra notas. | La web publicaría productos archivados y precios de un canal que se quiso apagar. | F2·2       |
| P2   | El PUT recrea las piezas, que cambian de ID.                                     | Los colores se asignan a piezas (T8) y la orden de producción usa IDs de pieza.   | F2·3       |
| P3   | `activeOnly=false` se lee como `true`.                                           | El selector de colores podría mostrar colores inactivos.                          | F2·4       |
| P4   | Doble consumo en la producción de llaveros.                                      | Generar una orden desde un pedido de llaveros descontaría el doble.               | F2·5       |
| P5   | API con superusuario y migraciones en el CMD de la API.                          | Impide el modelo de roles de §5.3.                                                | F2·6, F3·2 |
| P6   | Sin CI ni request id.                                                            | No se puede seguir un pedido entre los dos sistemas.                              | F2·7, F2·8 |

---

## 5. Arquitectura objetivo

### 5.1 Diagrama

```
             local: tienda.localhost · sistema.localhost · correo.localhost
             EC2:   tiendaplastik.com · sistema.tiendaplastik.com (HTTPS)
                                   │
                           ┌───────▼────────┐
                           │     Caddy      │  TLS, cabeceras, x-request-id,
                           │ (único público)│  404 a /api/internal/* y /api/integrations/*
                           └───┬────────┬───┘
                               │        │
                  ┌────────────▼──┐  ┌──▼──────────────┐
                  │  storefront   │  │  tienda3d-web   │  proxy /api/* → tienda3d-api
                  │  (Next.js)    │  │  (Next.js)      │
                  └──┬───┬─────▲──┘  └──────┬──────────┘
   API de servicio   │   │     │ eventos    │
   (registra pedido) │   │     │ firmados   │
                  ┌──▼───┴─────┴────────────▼──┐
                  │        tienda3d-api        │──── volumen media (rw)
                  │        (NestJS)            │──── volumen privado t3d (adjuntos)
                  └──────────────┬─────────────┘
                                 │ tienda3d_app
  storefront_app  ┌──────────────▼────────────────────────────────┐
  ───────────────►│ PostgreSQL 16 (contenedor hoy → RDS mañana)   │
                  │  base tienda3d:   public (sistema)            │
  storefront_     │                   storefront_v1 (vistas) ◄────┼── storefront_reader
  reader ────────►│  base storefront: clientes, pedidos, pagos    │
                  └───────────────────────────────────────────────┘
  storefront-worker (misma imagen que storefront): outbox, mails, limpieza
  volumen media: tienda3d-api escribe · storefront y su worker leen (ro)
```

### 5.2 Dueño de cada dato

| Dato                                                                                          | Escribe (dueño)                                                          | Lee                                                      | Por dónde                                      |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------- | ---------------------------------------------- |
| Productos, recetas, costos, precios por canal                                                 | tienda3d                                                                 | —                                                        | —                                              |
| Publicaciones web, variantes, colores, atributos, fotos, categorías web, ajustes de la tienda | tienda3d (admin)                                                         | storefront                                               | vistas `storefront_v1`                         |
| Precio publicado (Venta Directa, cliente normal, cantidad 1)                                  | tienda3d (cálculo automático)                                            | storefront                                               | vista                                          |
| Stock de venta web                                                                            | tienda3d                                                                 | storefront                                               | vista + reserva por API al registrar el pedido |
| Cuentas de cliente, sesiones, direcciones                                                     | storefront                                                               | tienda3d (como `Customer` tipo STANDARD, origen web: D4) | evento `customer.upserted`                     |
| Pedido (datos de la compra)                                                                   | storefront                                                               | tienda3d (registro)                                      | API `POST …/orders`                            |
| Estado de **pago**                                                                            | storefront (MP en F19; transferencia confirmada por el admin vía evento) | tienda3d                                                 | eventos                                        |
| Estado de **preparación / entrega**                                                           | tienda3d                                                                 | storefront                                               | eventos                                        |
| Solicitudes de personalización                                                                | storefront (recibe) → tienda3d (gestiona)                                | —                                                        | outbox con adjunto                             |
| Mails al cliente y aviso de pedido a la tienda                                                | storefront                                                               | —                                                        | SMTP                                           |

### 5.3 Bases y roles

Una instancia de PostgreSQL con **dos bases**, igual que tendrá RDS. Ningún servicio usa el
superusuario.

| Rol                                        | Base       | Puede                                                                  | Lo usa                            |
| ------------------------------------------ | ---------- | ---------------------------------------------------------------------- | --------------------------------- |
| `postgres` (superusuario; _master_ en RDS) | todas      | todo                                                                   | solo el init y el mantenimiento   |
| `tienda3d_owner`                           | tienda3d   | dueño de `public` y `storefront_v1`; DDL                               | servicio `tienda3d-migrate`       |
| `tienda3d_app`                             | tienda3d   | SELECT/INSERT/UPDATE/DELETE en `public`, uso de secuencias, sin DDL    | `tienda3d-api`                    |
| `storefront_reader`                        | tienda3d   | `USAGE` en `storefront_v1` + `SELECT` en sus vistas. Nada en `public`. | `storefront`, `storefront-worker` |
| `storefront_owner`                         | storefront | dueño; migraciones Prisma                                              | servicio `storefront-migrate`     |
| `storefront_app`                           | storefront | DML                                                                    | `storefront`, `storefront-worker` |

Reglas:

- `REVOKE CONNECT ON DATABASE … FROM PUBLIC` en las dos bases.
- `ALTER DEFAULT PRIVILEGES FOR ROLE <owner>`, para que las tablas nuevas de cada migración le den permisos al rol `_app`.
- Ajustes de `storefront_reader`: `default_transaction_read_only = on`, `statement_timeout = '5s'`, `idle_in_transaction_session_timeout = '10s'`, `search_path = storefront_v1` y `CONNECTION LIMIT 10`.
- Las vistas usan `security_barrier`. Pertenecen a `tienda3d_owner` y corren con sus permisos, así que el lector no necesita acceso a las tablas.
- Nada de esto requiere superusuario: el mismo script corre en RDS.

### 5.4 Contrato de lectura `storefront_v1`

Vistas (columnas mínimas). Solo muestran publicaciones `PUBLISHED`, con producto del sistema activo
y precio calculado:

| Vista                | Columnas                                                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `products`           | `id, slug, name, summary, description, seo_title, seo_description, option_label, featured, sort_order, published_at, updated_at`                                       |
| `variants`           | `id, product_id, sku, member_value_key, member_value_label, member_sort, price_cents, availability, available_quantity, max_per_order, lead_time_days, image_id, sort` |
| `variant_options`    | `variant_id, option_kind ('member'\|'color'\|'attribute'), option_key, option_label, value_key, value_label, color_hex, option_sort, value_sort`                       |
| `images`             | `id, product_id, path, alt, width, height, position, color_value_key`                                                                                                  |
| `categories`         | `id, slug, name, description, parent_id, image_path, sort_order`                                                                                                       |
| `product_categories` | `product_id, category_id`                                                                                                                                              |
| `slug_redirects`     | `old_slug, product_slug`                                                                                                                                               |
| `store_settings`     | `shipping_flat_rate_cents, free_shipping_from_cents, pickup_enabled, pickup_instructions, bank_transfer_enabled, bank_transfer_instructions, notification_email`       |

- Los montos se exponen en **centavos enteros** (el storefront ya trabaja así); tienda3d sigue con `Decimal(14,2)`.
- **Ninguna vista expone** costos, recetas, proveedores, markups, notas internas, clientes ni usuarios.
- Versionado: los cambios aditivos van en `v1`; un cambio que rompe crea `storefront_v2` y se convive hasta migrar el sitio.

### 5.5 Integración entre sistemas

**Del storefront a tienda3d.** Llamadas HTTP por la red interna a
`http://tienda3d-api:3001/api/integrations/storefront/v1/…`:

| Endpoint                           | Cuándo                                                                                                                               | Idempotencia                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| `POST /orders`                     | al confirmar la compra (sincrónico, D2): valida precios contra el precio publicado, reserva stock y devuelve el código `W-AAAA-NNNN` | `externalId` = uuid del pedido del sitio |
| `POST /orders/{externalId}/events` | `payment_updated`, `cancelled_by_customer` (por outbox)                                                                              | `eventId`                                |
| `POST /customers`                  | `customer.upserted` (por outbox)                                                                                                     | id del cliente en el sitio               |
| `POST /quote-requests` (multipart) | solicitud de personalización (por outbox)                                                                                            | id de la solicitud                       |
| `GET /ping`                        | health de la integración                                                                                                             | —                                        |

- **Autenticación:** `Authorization: Bearer <clave>`. La clave tiene 32 bytes aleatorios; tienda3d guarda solo su SHA-256 en `integration_clients` (con alcances, `lastUsedAt` y `revokedAt`) y la compara con `timingSafeEqual`.
- **Rotación:** se admiten dos claves activas a la vez durante el cambio.
- **Exposición:** la ruta es `@Public` para el JWT, pero lleva su propio guard y su propio límite. El proxy de `tienda3d-web` y Caddy devuelven 404 a `/api/integrations/*`: solo se llega por la red interna.

**De tienda3d al storefront.** Eventos a `http://storefront:3100/api/internal/events/` (con barra final: el sitio usa `trailingSlash`):

| Evento                                                                           | Efecto en el sitio                                                     |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `catalog.changed {scope, ids}`                                                   | `revalidateTag` del catálogo, del producto o de los ajustes            |
| `order.fulfillment_changed {externalId, code, status, trackingCode?, changedAt}` | actualiza el pedido, suma al historial y manda mail al cliente         |
| `order.payment_confirmed_manually {externalId, code, paidAt}`                    | marca la transferencia como pagada y emite `payment_updated` de vuelta |

**Firma y entrega** (en los dos sentidos, para eventos):

- Cabeceras `X-TP-Event-Id`, `X-TP-Timestamp` y `X-TP-Signature: v1=<hex(HMAC-SHA256(secreto, timestamp + "." + cuerpo))>`.
- El receptor rechaza la firma inválida y los timestamps fuera de ±5 min, y deduplica por `eventId` en una tabla `inbound_events`.
- Hay un secreto distinto por sentido.
- **Outbox** en los dos lados (tabla `outbox_events`):
  - tienda3d despacha con `@nestjs/schedule` cada 15 s; el storefront, desde su worker.
  - Reintentos con backoff exponencial de 30 s a 1 h, durante 48 h.
  - Lo que no se entrega queda como alerta en el panel.
- **Trazabilidad:** `x-request-id` se propaga en cada llamada y evento, y queda en los logs de los dos lados.

### 5.6 Estados del pedido

El estado único de hoy (`domain/orders.ts`) mezcla pago y preparación. Se separa en dos ejes, cada
uno con un dueño:

| Eje                               | Dueño      | Estados                                                                                                                |
| --------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| Pago (`paymentStatus`)            | storefront | `PENDING` → `AWAITING_TRANSFER` → `APPROVED` · `REJECTED` · `REFUNDED` (este último en F19)                            |
| Preparación (`fulfillmentStatus`) | tienda3d   | `RECEIVED` → `PREPARING` → `READY_FOR_PICKUP` (retiro) / `SHIPPED` con seguimiento (envío) → `DELIVERED` · `CANCELLED` |

Reglas:

- `PREPARING` exige pago `APPROVED`.
- `CANCELLED` libera el stock reservado.
- El cliente ve una etiqueta combinada ("Esperando tu transferencia", "En preparación", "Listo para retirar", "Enviado — seguimiento …", "Entregado", "Cancelado").
- Las transiciones por forma de entrega se portan desde `ADMIN_TRANSITIONS` del storefront.

### 5.7 Fotos y archivos

| Volumen       | Escribe      | Lee                           | Contenido                                                             |
| ------------- | ------------ | ----------------------------- | --------------------------------------------------------------------- |
| `media`       | tienda3d-api | storefront (ro), tienda3d-api | `catalog/<webProductId>/<uuid>.webp`, `categories/<uuid>.webp`        |
| `t3d-private` | tienda3d-api | tienda3d-api                  | adjuntos de solicitudes de personalización                            |
| `sf-private`  | storefront   | storefront                    | adjuntos pendientes de entregar (se borran al confirmarse la entrega) |

- Proceso al subir: verificación de tipo por _magic bytes_ (jpg, png, webp), límite de 15 MB, `sharp` → WebP de máximo 2000 px y sin metadatos EXIF.
- Las dos apps corren con uid 1001: el volumen compartido no necesita permisos especiales.
- El almacenamiento queda detrás de un puerto (`MediaStorage`) para pasar a S3 si un día hay más de un host.

### 5.8 Secretos

**Principios:**

1. Nunca en el código, en las imágenes ni en `docker-compose.yml`. Los `.dockerignore` excluyen `.env*` y `secrets/`.
2. **Nunca como variable de entorno** en runtime: se montan como **archivos** en `/run/secrets/<nombre>` y las apps aceptan `NOMBRE_FILE` (F1·1). Así no aparecen en `docker inspect` ni los heredan los procesos hijos.
3. Un secreto por propósito y por ambiente. Nada compartido entre local y producción.
4. Validación al arrancar: en producción no se levanta con secretos faltantes, cortos o de ejemplo (F1·2).
5. Todo se puede **rotar** sin tocar código (runbook en F1·6).
6. Escaneo automático: gitleaks en los hooks locales `pre-commit` y `pre-push` (F1·4), sin GitHub Actions.

**Herramientas (todas gratuitas):**

| Ambiente | Dónde viven                                                                                                                                                                          | Cómo llegan al contenedor                                                                                                                                                                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local    | `tienda-plastik-infra/secrets/local/*.txt` (ignorado por git, permisos `600`), generados con `openssl rand` por `scripts/secrets/init-local.sh`                                      | `secrets:` de Compose (archivos)                                                                                                                                                                                                                                                  |
| EC2      | **AWS Systems Manager Parameter Store**, parámetros `SecureString` de nivel **estándar** bajo `/tienda-plastik/prod/<servicio>/<nombre>`, cifrados con la clave administrada por AWS | Un servicio systemd (`fetch-secrets`) corre antes de `docker compose up`, lee por `GetParametersByPath` con el **rol IAM de la instancia** (sin claves de AWS en el disco) y escribe en tmpfs `/run/tienda-plastik/secrets` (`0400`, uid 1001), que Compose monta como `secrets:` |

**Costo del almacén en EC2:**

- Parameter Store no cobra los parámetros de nivel estándar ([AWS: tipos y niveles de parámetros](https://docs.aws.amazon.com/systems-manager/latest/userguide/parameter-store-advanced-parameters.html)).
- El descifrado de los `SecureString` usa KMS, que se factura aparte ([AWS: KMS y Parameter Store](https://docs.aws.amazon.com/kms/latest/developerguide/services-parameter-store.html)). KMS incluye **20.000 solicitudes por mes gratis** ([precios de KMS](https://aws.amazon.com/kms/pricing/)), y aquí las lecturas son unas pocas por arranque.
- Las alternativas pagas (Secrets Manager) no hacen falta.

**Inventario:**

| Secreto                                                      | Servicios                                                       | Uso                  |
| ------------------------------------------------------------ | --------------------------------------------------------------- | -------------------- |
| `pg_superuser_password`                                      | db (init)                                                       | administración       |
| `tienda3d_owner_password` · `tienda3d_app_password`          | tienda3d-migrate · tienda3d-api                                 | base del sistema     |
| `storefront_owner_password` · `storefront_app_password`      | storefront-migrate · storefront, worker                         | base del sitio       |
| `storefront_reader_password`                                 | storefront, worker                                              | lectura del catálogo |
| `jwt_secret` · `refresh_secret`                              | tienda3d-api                                                    | sesiones del panel   |
| `seed_admin_password`                                        | tienda3d-migrate (solo la primera vez)                          | admin inicial        |
| `storefront_api_key`                                         | storefront (en claro); en tienda3d se guarda su hash en la base | API de servicio      |
| `events_secret_t3d_to_sf` · `events_secret_sf_to_t3d`        | los dos                                                         | firma de eventos     |
| `session_secret` (si hace falta para firmar tokens de email) | storefront                                                      | cuentas de cliente   |
| `smtp_url`                                                   | storefront, worker                                              | mails                |
| `mp_access_token` · `mp_webhook_secret`                      | storefront (F19)                                                | Mercado Pago         |
| futuros: MELI, ARCA, WhatsApp                                | tienda3d-api                                                    | integraciones        |

**Alternativas también gratuitas**, por si no se va a AWS o para versionar secretos de un ambiente de
prueba: **SOPS + age** (archivos cifrados en git), **Infisical** autoalojado y **Bitwarden Secrets
Manager** (plan gratuito).

### 5.9 Redes y puertos

| Servicio                                       | Red                 | Puerto publicado en local                 | En EC2                                          |
| ---------------------------------------------- | ------------------- | ----------------------------------------- | ----------------------------------------------- |
| caddy                                          | `edge`              | 80 (y 443 con `tls internal`, opcional)   | 80/443 (único abierto en el Security Group)     |
| storefront · tienda3d-web                      | `edge` + `internal` | ninguno                                   | ninguno                                         |
| tienda3d-api · storefront-worker · migraciones | `internal`          | ninguno                                   | ninguno                                         |
| db                                             | `internal`          | `127.0.0.1:5452` solo con el perfil `dev` | ninguno (RDS: Security Group solo desde la EC2) |
| mailpit                                        | `internal` + `edge` | vía `correo.localhost`                    | no existe (SMTP real)                           |

---

## 6. Fases

Cada fase indica el repo, de qué depende, la estimación propuesta y sus tareas. Una tarea tiene
**Qué hacer** y **Cierra cuando**; la fase cierra con su **Verificación**.

| Fase      | Tema                                   | Repo           | Depende de     | Estimación    |
| --------- | -------------------------------------- | -------------- | -------------- | ------------- |
| F0        | Base de trabajo                        | t3d, sf        | —              | 3–5 h         |
| F1        | Secretos y configuración               | t3d, sf, infra | F0             | 8–12 h        |
| F2        | Endurecer tienda3d para integrarse     | t3d            | F0             | 12–20 h       |
| F3        | Ecosistema local en Docker             | infra, t3d, sf | F1, F2·1, F2·6 | 10–16 h       |
| F4        | Permisos de tienda online para `admin` | t3d            | F0             | 2–4 h         |
| F5        | Modelo del catálogo web                | t3d            | F2·2, F2·3, F4 | 16–24 h       |
| F6        | Fotos en volumen                       | t3d            | F3·5, F5·1     | 8–12 h        |
| F7        | Precio publicado = Venta Directa       | t3d            | F5·2           | 8–12 h        |
| F8        | Panel "Tienda online"                  | t3d            | F5, F6, F7     | 24–36 h       |
| F9        | Migración del catálogo actual          | t3d            | F8, D12        | 6–10 h        |
| F10       | Contrato de lectura                    | t3d, infra     | F5, F7         | 8–12 h        |
| F11       | Integración entre sistemas             | t3d, sf        | F3, F10        | 12–18 h       |
| F12       | El sitio lee el catálogo del sistema   | sf             | F9, F10, F11   | 12–18 h       |
| F13       | Cuentas de cliente                     | sf             | F12            | 20–30 h       |
| F14       | Pedidos de punta a punta               | t3d, sf        | F11, F13       | 30–45 h       |
| F15       | Solicitudes de personalización         | t3d, sf        | F11, F13       | 10–15 h       |
| F16       | Prueba integral local y decisión       | infra, sf      | F12–F15        | 12–18 h       |
| F21       | Catálogo y pedidos B2B en la tienda    | t3d, sf        | F13, F14, F15  | 23–33 h       |
| F22       | Medios de pago y antifraude            | sf, t3d, infra | F14, F16       | 48–71 h       |
| F23       | Cumplimiento legal de la tienda        | sf, t3d        | F14, F15, F21  | 14–23 h       |
| F24       | Llaveros personalizados por tandas     | t3d            | —              | 9–15 h        |
| **Local** |                                        |                |                | **295–449 h** |
| F17       | Despliegue en EC2 (si F16 da "sí")     | infra          | F16            | 16–24 h       |
| F18       | Base en RDS (largo plazo)              | infra          | F17            | 6–10 h        |
| F19       | Medios de pago en producción           | sf, infra      | F17, F22       | 4–8 h         |
| F20       | Lanzamiento y baja del WordPress       | infra, sf      | F17, F23       | 6–10 h        |

Lo que se puede hacer en paralelo: F4 con F2; F15 con F14; F9 en cuanto F8 permite cargar datos; F21·1 con F21·3.
F21 y F22 se agregaron después de F16 y van antes de F17 (D18, D19); F22·5, F22·6 y F22·7 se pueden hacer en paralelo. F23 también va antes de F17 (D22) y no espera a F22·8. F24 (D24) no depende de ninguna.

---

### F0 — Base de trabajo · 3–5 h

> **Objetivo:** repos en un punto estable, datos sensibles fuera de los repos y decisiones confirmadas.

- [ ] **F0·1 [t3d] El trabajo del sistema arranca desde su última versión corregida**
  - Para qué: que la unificación parta de todo lo arreglado en la auditoría, sin cambios sueltos ni ramas a medio subir.
  - Qué hacer:
    - Commitear el rename de `docs/FUNCIONALIDADES.md` → `docs/funcionalidades-sistema-gestion.md`.
    - Pushear `fix/auditoria-correcciones`.
    - Mergearla a `develop` y `develop` a `main` (o definir que `develop` es la base y dejarlo escrito).
  - Cierra cuando: la rama base de tienda3d contiene `dba0c3a` y `git status` está limpio.
- [ ] **F0·2 [t3d] Los volcados con datos de clientes quedan fuera de las carpetas de los repos**
  - Para qué: que una copia de la base con usuarios y clientes no termine en un commit, una imagen o una carpeta compartida.
  - Qué hacer: mover `tienda3d_dump_2026-07-22.sql` a una carpeta de respaldos fuera de los repos, con el disco cifrado (FileVault). Revisar que no queden otros `*.sql` o `*.dump`.
  - Cierra cuando: `find <repos> -maxdepth 2 -name '*.sql'` no devuelve volcados con datos.
- [ ] **F0·3 [t3d] Las decisiones abiertas del plan quedan definidas**
  - Para qué: trabajar sobre definiciones confirmadas y no sobre supuestos.
  - Qué hacer: registrar en §3 la respuesta de cada decisión abierta y ajustar las tareas que cambian.
  - Cierra cuando: §3 no tiene propuestas sin confirmar que bloqueen F1–F5.
- [ ] **F0·4 [t3d][sf] Sabemos qué pruebas pasan hoy en los dos sistemas antes de tocar nada**
  - Para qué: distinguir lo que rompa la unificación de lo que ya estaba roto.
  - Qué hacer: correr la verificación mínima de los dos repos y la e2e del storefront.
  - Cierra cuando: la bitácora registra los resultados (o los tests que fallan, con su motivo).
- [ ] **F0·5 [t3d] La dueña recibe las diferencias del catálogo para confirmarlas**
  - Para qué: publicar la tienda nueva con los productos, colores y precios que ella reconoce.
  - Qué hacer: armar el pedido con las 4 diferencias de §4.8 (TPK/PTK, Noche/Día, Riso, 380 vs 390), los 11 colores y a qué línea de filamento pertenecen, y el aviso de que los precios cambian (T5).
  - Cierra cuando: el pedido está enviado; su respuesta desbloquea F9.
  - Hecho así: respondido por Pablo el 2026-10-28 (ver D12 y el anexo). La comparación con datos reales queda para el final, con el dump de la base del sistema que tiene Camila.

**Verificación:** las cinco tareas cerradas.

---

### F1 — Secretos y configuración · 8–12 h

> **Objetivo:** los dos sistemas leen secretos desde archivos, rechazan valores débiles y no se puede
> commitear un secreto sin que salte una alarma.

- [ ] **F1·1 [t3d][sf] Los sistemas leen sus claves desde archivos y no desde variables de entorno**
  - Para qué: que las claves no queden expuestas en la configuración de los contenedores ni en los procesos que lanzan.
  - Qué hacer:
    - Crear un helper `readSecret(name)`: si existe `NAME_FILE`, lee el archivo y recorta el salto de línea; si no, usa `NAME`.
    - [t3d]: crear `apps/api/src/common/config/env.schema.ts` (zod) con **todas** las variables de §4.2, validado al arrancar (`ConfigModule.forRoot({ validate })`), y reemplazar las lecturas sueltas de `ConfigService.get` por el objeto tipado.
    - [t3d]: Prisma toma `DATABASE_URL`; armarla desde partes (`DB_HOST`, `DB_USER`, `DB_PASSWORD_FILE`…) en el arranque, antes de instanciar `PrismaService`.
    - [sf]: aplicar lo mismo en `src/server/env.ts`.
  - Cierra cuando:
    - con `JWT_SECRET_FILE=/run/secrets/jwt_secret` y sin `JWT_SECRET`, la API arranca;
    - con ambos ausentes, falla con un mensaje claro;
    - hay tests unitarios del helper y del esquema en los dos repos.
- [ ] **F1·2 [t3d][sf] Ningún sistema arranca en producción con claves débiles o de ejemplo**
  - Para qué: que un descuido de configuración no deje el sistema abierto con contraseñas conocidas.
  - Qué hacer:
    - [t3d]: sumar a `assertSecrets` la clave de la base, `SEED_ADMIN_PASSWORD` (si corre el seed) y las credenciales de integraciones habilitadas.
    - [sf]: en `production`, exigir `SITE_URL` https, secretos de ≥32 caracteres, `PAYMENTS_PROVIDER ≠ fake` y las claves de MP si el proveedor es `mercadopago`.
    - Los dos rechazan los valores de ejemplo conocidos (`changeme`, `admin123`, `cambiar-esta-clave`, `plastik-dev`, `replace-with-…`).
  - Cierra cuando: hay un test por regla, y arrancar en `production` con un valor de ejemplo corta con el nombre de la variable.
- [ ] **F1·3 [infra] Las claves locales se generan con un solo comando**
  - Para qué: armar el entorno sin inventar ni pasarse contraseñas a mano.
  - Qué hacer: `scripts/secrets/init-local.sh` crea cada archivo del inventario (§5.8) con `openssl rand -base64 32`, permisos `600`, **sin pisar los que existen**, e imprime la lista (no los valores).
  - Cierra cuando: correrlo dos veces no cambia ningún archivo, y `git status` no los muestra.
- [ ] **F1·4 [t3d][sf][infra] Un commit con una clave adentro se frena antes de salir de la máquina**
  - Para qué: que ninguna clave llegue a GitHub por error, sin gastar minutos de GitHub Actions.
  - Qué hacer:
    - `.gitleaks.toml` con una allowlist acotada: `apps/api/src/common/config/validate-secrets.spec.ts` en [t3d] y el commit `a23354bc` en [sf].
    - lefthook como devDependency (se instala solo con `pnpm install`; en [infra], binario de brew):
      - `pre-commit` corre `gitleaks git --staged`;
      - `pre-push` corre `gitleaks git` sobre los commits que se suben.
    - Script `scripts/hooks/gitleaks.sh` que usa el binario local y, si no está, la imagen `zricethezav/gitleaks`.
    - Documentarlo en el README de cada repo. **Sin GitHub Actions.**
  - Cierra cuando:
    - un commit con un token falso se rechaza en local;
    - el escaneo del historial completo da 0 hallazgos fuera de la allowlist.
- [ ] **F1·5 [t3d] La base del taller deja de usar las contraseñas de ejemplo**
  - Para qué: cerrar el acceso con claves públicas (`changeme`, `admin123`) a la base en uso.
  - Qué hacer:
    - `ALTER USER` del Postgres local con la clave nueva y cambio de la clave del admin desde el panel.
    - Mover los dos valores a archivos de secretos.
    - **Pedir OK antes**, porque toca la base en uso.
    - **Se hace con el despliegue** (decisión de Pablo, 2026-10-28).
  - Cierra cuando: el `.env` de [t3d] no contiene `changeme` ni `admin123`, y el login funciona con la clave nueva.
- [ ] **F1·6 [infra] Hay un procedimiento escrito para cambiar cada clave**
  - Para qué: poder rotar una clave comprometida en minutos y sin cortar el servicio.
  - Qué hacer: escribir `docs/secretos.md` con la tabla de §5.8, el procedimiento de rotación de cada secreto (base, JWT, clave de API con dos activas, secretos de eventos, MP) y qué reiniciar en cada caso.
  - Cierra cuando: hay una rotación de prueba de `storefront_api_key` hecha siguiendo el runbook, sin cortar la integración (después de F11).
  - Hecho así: `tienda-plastik-infra/docs/secretos.md` con dónde vive cada secreto, una tabla de qué recrear y cuánto corta cada cambio, y el procedimiento de cada uno. La clave de API rota con dos activas (registrar, recrear el sitio y el worker, revocar la vieja); los secretos de avisos, cambiando los dos lados (los avisos rechazados se reintentan solos); las contraseñas de la base, con `ALTER ROLE` leyendo el archivo y recreando sus servicios (segundos de corte, o rol nuevo para cero); JWT, cerrando las sesiones del panel. Aclara que un archivo de secreto reemplazado no llega al contenedor hasta recrearlo. Rotación de prueba de `storefront_api_key` en el ecosistema siguiendo el runbook: el ping del sitio dio 200 antes, con las dos claves y con la nueva; la vieja revocada da 401; queda registrada en el documento.

**Verificación:** tests de los dos repos en verde; `gitleaks git` en verde en los tres repos.

---

### F2 — Endurecer tienda3d para integrarse · 12–20 h

> **Objetivo:** que el sistema sea una fuente de verdad confiable para la web y se pueda construir
> como en producción.

- [ ] **F2·1 [t3d] El panel del sistema se puede construir como imagen de producción**
  - Para qué: probar el ecosistema como va a correr en el servidor y poder desplegarlo (F-30).
  - Qué hacer: seguir los pasos que dejó el plan de auditoría (§F-30 de `correcciones-auditoria-2026-08.md`): reproducir con `docker build --target build`, probar `pnpm deploy --filter web` o copiar el workspace completo al stage de build, y `outputFileTracingRoot`.
  - Cierra cuando: `docker compose -f docker-compose.yml build web` termina y `/login` responde 200 desde la imagen.
- [ ] **F2·2 [t3d] Editar un producto no cambia lo que no se tocó**
  - Para qué: que guardar una ficha no reactive productos archivados ni vuelva a habilitar Venta Directa, cosas que la tienda publicaría.
  - Qué hacer:
    - En el PUT, `isActive` omitido conserva el valor actual.
    - `channels` omitido conserva los canales.
    - La respuesta del PUT respeta la visibilidad de `notes`.
  - Cierra cuando: hay tests de integración para los tres casos (producto archivado, Directa apagada y usuario sin `parameter:write`).
- [ ] **F2·3 [t3d] Las piezas de un producto conservan su identidad al editarlo**
  - Para qué: poder atar los colores de la tienda y las órdenes de producción a cada pieza.
  - Qué hacer: el PUT hace upsert de las piezas por `id` (crea las nuevas, actualiza las existentes y borra solo las quitadas). Agregar `id` opcional a `pieceSchema` y mandarlo desde `product-editor.tsx`.
  - Cierra cuando: editar los gramos de una pieza mantiene su `id` (test), y las órdenes de producción existentes no se rompen.
- [ ] **F2·4 [t3d] El filtro de activos e inactivos funciona en insumos y categorías**
  - Para qué: que el selector de colores no ofrezca colores dados de baja.
  - Qué hacer: reemplazar `z.coerce.boolean` por un parser de `'true'`/`'false'` en `materials.controller.ts:59` y `categories.controller.ts:37`.
  - Cierra cuando: un test con `activeOnly=false` devuelve los inactivos.
- [ ] **F2·5 [t3d] Producir llaveros consume solo las piezas de su escala**
  - Para qué: que una orden de producción de llaveros no descuente el doble de filamento.
  - Qué hacer: en `productions.service.ts` (consumo y costo), usar las piezas `INDIVIDUAL` para cantidades 1–4 y `BATCH ÷ keychain_batch_size` para 5+, igual que las cotizaciones.
  - Cierra cuando: un test con un producto KEYCHAIN da el mismo consumo que la cotización para 1 y para 10 unidades.
- [ ] **F2·6 [t3d] El sistema funciona con un usuario de base sin privilegios**
  - Para qué: que una falla en la API no pueda cambiar la estructura de la base ni leer más de lo que necesita.
  - Qué hacer:
    - Sacar `prisma migrate deploy` del CMD de `apps/api/Dockerfile` y crear el target o comando `migrate`, que corre con `MIGRATION_DATABASE_URL` (owner) y después aplica `db/grants.sql` (F10·2).
    - La API usa `DATABASE_URL` con `tienda3d_app`.
    - Documentar en el README cómo se corre en local sin el repo de infra.
  - Cierra cuando: con la API conectada como `tienda3d_app`, toda la suite de integración pasa y un `CREATE TABLE` desde esa conexión falla.
- [ ] **F2·7 [t3d] Un cambio que rompe las pruebas no se puede subir**
  - Para qué: sostener la calidad con verificación local, sin depender de GitHub Actions.
  - Qué hacer:
    - Hooks de lefthook (los de F1·4 más los de verificación):
      - `pre-commit` corre formato y lint de los archivos tocados;
      - `pre-push` corre `pnpm typecheck` y los tests unitarios.
    - Script `pnpm verify` que corre typecheck, lint, tests unitarios y tests de integración. Para la integración levanta un Postgres efímero con `docker run --rm` si no hay `TEST_DATABASE_URL`.
    - **Sin GitHub Actions.**
  - Cierra cuando:
    - un push con un test roto se rechaza;
    - `pnpm verify` en verde desde un clon limpio.
- [ ] **F2·8 [t3d] Cada pedido se puede seguir en los registros de los dos sistemas**
  - Para qué: diagnosticar un problema de punta a punta con un solo identificador.
  - Qué hacer:
    - `pinoHttp.genReqId` toma `x-request-id` si viene y, si no, genera uno.
    - La API devuelve el id en la respuesta.
    - El proxy de la web lo reenvía.
  - Cierra cuando: un request con `x-request-id: prueba-123` aparece con ese id en el log de la API.
- [ ] **F2·9 [t3d] La sesión del panel se renueva sola en todas las secciones**
  - Para qué: que el admin no vuelva al login en Clientes, Categorías, Reportes o Tienda online.
  - Qué hacer: sumar `/clientes`, `/categorias`, `/reportes` y `/tienda-online` a `PROTECTED_PREFIX` (`apps/web/src/proxy.ts`).
  - Cierra cuando: navegar a `/clientes` con el access token por vencer lo refresca sin pasar por el login.

**Verificación:** `pnpm verify` de [t3d] en verde y build de las dos imágenes de producción.

---

### F3 — Ecosistema local en Docker · 10–16 h

> **Objetivo:** levantar todo el ecosistema, como en producción, con un solo comando.

- [ ] **F3·1 [infra] El ecosistema tiene su repo de infraestructura**
  - Para qué: un lugar único para levantar, respaldar y desplegar los dos sistemas juntos (D1).
  - Qué hacer: crear el repo privado en la carpeta madre con:
    - `compose.yaml`, `compose.dev.yaml`, `Caddyfile`;
    - `db/init/`, `scripts/` y `docs/`;
    - `secrets/` en `.gitignore`;
    - un README con el arranque.
  - Cierra cuando: el repo existe en GitHub y `CLAUDE.md` de la carpeta madre lo lista.
- [ ] **F3·2 [infra] Cada servicio entra a la base solo con los permisos que necesita**
  - Para qué: que el sitio no pueda tocar los datos del sistema y viceversa.
  - Qué hacer:
    - `db/init/00-roles.sh` lee `/run/secrets/*` y crea los roles y las bases de §5.3 con `REVOKE CONNECT … FROM PUBLIC`.
    - Debe ser idempotente y no requerir superusuario más allá del init, para reusarlo en RDS (F18).
    - El puerto se publica solo en `127.0.0.1:5452` con el perfil `dev`.
  - Cierra cuando: `storefront_reader` no puede conectarse a la base `storefront`, `storefront_app` no puede conectarse a `tienda3d` y `tienda3d_app` no puede hacer DDL.
- [ ] **F3·3 [infra] El ecosistema completo se levanta con un comando**
  - Para qué: probar todo en local tal como va a correr en el servidor.
  - Qué hacer:
    - Servicios `db`, `tienda3d-migrate`, `tienda3d-api`, `tienda3d-web`, `storefront-migrate`, `storefront`, `storefront-worker` (desde F11), `mailpit` y `caddy`.
    - `build.context` apunta a `../tienda3d` y `../tienda-plastik-page/storefront`.
    - Healthchecks en todos y `depends_on` con `service_healthy` / `service_completed_successfully`.
    - `restart: unless-stopped`, logs `json-file` con `max-size`.
  - Cierra cuando: desde cero (sin volúmenes), `docker compose up -d --build` deja todo en `healthy`, con los dos sitios respondiendo.
- [ ] **F3·4 [infra] Una sola puerta de entrada atiende al público**
  - Para qué: que las rutas internas entre los sistemas no se puedan alcanzar desde afuera.
  - Qué hacer:
    - `tienda.localhost` → storefront, `sistema.localhost` → tienda3d-web, `correo.localhost` → mailpit.
    - Responde 404 a `/api/internal/*` y `/api/integrations/*`.
    - Cabeceras de seguridad (HSTS solo con TLS, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`) y `x-request-id`.
    - `tls internal` opcional para probar cookies `Secure`.
  - Cierra cuando: `curl http://tienda.localhost/api/internal/events` da 404 desde el host, y desde la red interna da 401 sin firma (después de F11).
  - Hecho así: un snippet `(puerta)` en el `Caddyfile` que importan los tres sitios: `respond 404` para `/api/internal*` y `/api/integrations*`, `X-Request-Id` propio en el pedido y en la respuesta (el del navegador no se usa), cabeceras de seguridad con `?` para no pisar las que manda la app, y sin `Server`. HSTS y `tls internal` quedan comentados (producción, F17·5). Probado: desde el host dan 404 `POST /api/internal/events/` y sus variantes (sin barra final, mayúsculas, doble barra, `%2F`, `./`) y `/api/integrations/...` en `sistema.localhost`; desde la red interna el receptor sigue dando 401 sin firma; los tres sitios responden.
- [ ] **F3·5 [infra] El sistema guarda las fotos y el sitio solo puede leerlas**
  - Para qué: compartir las fotos sin que el sitio pueda modificarlas ni borrarlas.
  - Qué hacer: crear `pgdata`, `media` (rw en tienda3d-api, `:ro` en storefront y worker), `t3d-private`, `sf-private` y `backups`, con uid 1001.
  - Cierra cuando: la API escribe un archivo en `media`, el storefront lo lee, y escribir desde el storefront falla con `EROFS`.
- [ ] **F3·6 [infra] Ninguna clave aparece en la configuración de los contenedores**
  - Para qué: que inspeccionar un contenedor no revele contraseñas.
  - Qué hacer: sección `secrets:` de Compose con los archivos de `secrets/local/`; cada servicio monta solo los suyos y recibe `*_FILE`. `NODE_ENV=production` en el perfil por defecto.
  - Cierra cuando: `docker inspect` de cada contenedor no contiene ningún valor de `secrets/local/`, y las cookies del sistema salen con `Secure` bajo `tls internal`.
- [ ] **F3·7 [infra] Todo el ecosistema se respalda y se restaura con un comando**
  - Para qué: recuperar bases y fotos después de un error o de perder el equipo.
  - Qué hacer:
    - `scripts/backup.sh` hace `pg_dump -Fc` de las dos bases y `tar` de `media` y de los privados, con fecha, a `backups/`.
    - `scripts/restore.sh` pide confirmación antes de pisar.
    - `make up/down/logs/backup/restore/ps`.
  - Cierra cuando: un backup restaurado en un ecosistema limpio deja los dos sitios con los mismos datos y fotos.
- [ ] **F3·8 [infra] Se puede desarrollar sobre el ecosistema con recarga en vivo**
  - Para qué: trabajar en cualquiera de los dos sistemas sin reconstruir imágenes.
  - Qué hacer: `compose.dev.yaml` con bind mounts y hot reload de las dos apps sobre el mismo Postgres.
  - Cierra cuando: un cambio en un componente del storefront o del panel se ve sin reconstruir la imagen.

**Verificación:** desde un clon limpio, `scripts/secrets/init-local.sh && make up` deja el ecosistema
funcionando, y `make backup && make restore` funciona.

---

### F4 — Permisos de tienda online para `admin` · 2–4 h

> **Objetivo:** que solo el rol `admin` (T1) vea y gestione la tienda online.

- [ ] **F4·1 [t3d] Solo el rol admin tiene permisos sobre la tienda online**
  - Para qué: que operadores y usuarios de solo lectura no puedan publicar productos ni ver pedidos web.
  - Qué hacer:
    - Crear `ecommerce:read`, `ecommerce:write` (catálogo web y fotos), `ecommerce:orders` (pedidos web y solicitudes) y `ecommerce:settings` (ajustes de la tienda), con descripción en español.
    - Migración con `INSERT … ON CONFLICT DO NOTHING` de los permisos y su asignación al rol `admin`.
    - En `seed.ts`: sumarlos a `PERMISSIONS` y **excluirlos** de `operator` y de `viewer`, que toma todas las `:read`.
  - Cierra cuando:
    - un test del seed comprueba que `admin` los tiene y `operator`/`viewer` no;
    - `route-permissions.spec.ts` reconoce las claves;
    - aplicar la migración sobre una copia de la base en uso se los da al admin actual.
- [ ] **F4·2 [t3d] El admin ve la sección Tienda online en el menú**
  - Para qué: entrar a la gestión del ecommerce desde el sistema.
  - Qué hacer: agregar el grupo en `apps/web/src/components/nav.ts` (Publicaciones, Pedidos web, Solicitudes, Categorías web, Ajustes), cada ítem con su permiso. Los clientes de la web se ven en Clientes, con su filtro (D4).
  - Cierra cuando: con el usuario `operator` el grupo no aparece y las rutas redirigen; con `admin`, sí.

**Nota:** el RBAC es dinámico, así que un admin podría darle `ecommerce:*` a otro rol desde
Administración → Roles. Es aceptable, porque solo el admin tiene `role:manage`.

**Verificación:** verificación mínima de [t3d].

---

### F5 — Modelo del catálogo web · 16–24 h

> **Objetivo:** que el sistema pueda describir todo lo que muestra la tienda, sin tocar el modelo de
> costeo.

- [ ] **F5·1 [t3d] El sistema puede describir todo lo que muestra la tienda**
  - Para qué: tener la base para gestionar desde el sistema publicaciones, variantes, fotos, categorías y ajustes.
  - Qué hacer: crear los modelos (borrador abajo) con `@@map` snake_case y columnas camelCase, como el resto. Agregar el módulo `apps/api/src/modules/web-catalog/` y sus schemas y DTOs en `packages/shared/src/schemas/web-catalog.ts` + `types/web-catalog.ts`.
  - Cierra cuando: la migración aplica sobre una base vacía y sobre una copia de la base en uso.

  ```prisma
  enum WebProductStatus { DRAFT PUBLISHED HIDDEN }
  enum WebAvailability  { MADE_TO_ORDER STOCK_ONLY STOCK_THEN_ORDER }
  enum WebPriceState    { OK NO_PRICE }

  model WebProduct {            // "publicación": lo que el cliente ve como un producto
    id             String   @id @default(cuid())
    slug           String   @unique
    name           String
    summary        String   @default("")
    description    String   @default("")      // formato de texto simple del storefront
    seoTitle       String?
    seoDescription String?
    optionLabel    String   @default("Modelo") // nombre de la opción de los miembros: "Tamaño", "Modelo"…
    status         WebProductStatus @default(DRAFT)
    publishedAt    DateTime?
    featured       Boolean  @default(false)
    sortOrder      Int      @default(0)
    members        WebProductMember[]
    colorOptions   WebColorOption[]
    attributes     WebAttribute[]
    variants       WebVariant[]
    images         WebImage[]
    categories     WebProductCategory[]
    slugHistory    WebProductSlug[]
    createdAt      DateTime @default(now())
    updatedAt      DateTime @updatedAt
    @@map("web_products")
  }

  model WebProductMember {      // producto del sistema que es una variante de la publicación (T7)
    id           String  @id @default(cuid())
    webProductId String
    productId    String  @unique   // un producto del sistema está en una sola publicación
    valueLabel   String            // "280", "390"; vacío si la publicación tiene un solo miembro
    sortOrder    Int     @default(0)
    isActive     Boolean @default(true)
    @@map("web_product_members")
  }

  model WebColorOption {        // T8: colores elegidos de una línea de filamento
    id             String @id @default(cuid())
    webProductId   String
    label          String @default("Color")    // "Color", "Color de la tapa"…
    filamentLineId String                      // Material padre (FILAMENT, parentId null)
    sortOrder      Int    @default(0)
    values         WebColorValue[]             // subconjunto de hijos activos de la línea
    pieces         WebColorOptionPiece[]       // qué piezas de cada miembro toman este color
    @@map("web_color_options")
  }
  model WebColorValue       { optionId String; materialId String; sortOrder Int @default(0); @@id([optionId, materialId]); @@map("web_color_values") }
  model WebColorOptionPiece { optionId String; pieceId String; @@id([optionId, pieceId]); @@map("web_color_option_pieces") }

  model WebAttribute {          // D6: opciones informativas, sin impacto en el precio ("Tipo de hoja")
    id           String @id @default(cuid())
    webProductId String
    label        String
    sortOrder    Int    @default(0)
    values       WebAttributeValue[]
    @@map("web_attributes")
  }
  model WebAttributeValue { id String @id @default(cuid()); attributeId String; slug String; label String; sortOrder Int @default(0); @@unique([attributeId, slug]); @@map("web_attribute_values") }

  model WebVariant {            // combinación vendible: miembro × colores × atributos
    id             String  @id @default(cuid())
    webProductId   String
    memberId       String
    sku            String  @unique            // "<SKU del miembro>-VNN", inmutable
    selectionKey   String                     // clave canónica de la combinación
    isActive       Boolean @default(true)
    availability   WebAvailability @default(MADE_TO_ORDER)
    stockQuantity  Int     @default(0)
    maxPerOrder    Int?
    leadTimeDays   Int?
    imageId        String?
    legacySku      String?                    // SKU que tenía en WooCommerce
    selections     WebVariantSelection[]
    @@unique([webProductId, selectionKey])
    @@map("web_variants")
  }
  model WebVariantSelection { variantId String; colorOptionId String?; materialId String?; attributeValueId String?; @@map("web_variant_selections") }

  model WebImage { id String @id @default(cuid()); webProductId String; path String; alt String @default(""); width Int; height Int; position Int @default(0); colorMaterialId String?; @@map("web_images") }
  model WebCategory { id String @id @default(cuid()); slug String @unique; name String; description String @default(""); parentId String?; imagePath String?; sortOrder Int @default(0); isActive Boolean @default(true); @@map("web_categories") }
  model WebProductCategory { webProductId String; webCategoryId String; @@id([webProductId, webCategoryId]); @@map("web_product_categories") }
  model WebProductSlug { slug String @id; webProductId String; createdAt DateTime @default(now()); @@map("web_product_slugs") }

  model WebPrice {              // precio publicado por producto del sistema (F7)
    productId   String   @id
    price       Decimal? @db.Decimal(14, 2)
    state       WebPriceState
    reason      String?            // por qué no hay precio
    inputsHash  String
    computedAt  DateTime
    @@map("web_prices")
  }
  model WebPriceHistory { id String @id @default(cuid()); productId String; previous Decimal? @db.Decimal(14, 2); price Decimal? @db.Decimal(14, 2); changedAt DateTime @default(now()); cause String; @@index([productId, changedAt]); @@map("web_price_history") }

  model EcommerceSettings {     // fila única id = 1
    id                       Int     @id @default(1)
    shippingFlatRate         Decimal? @db.Decimal(14, 2)
    freeShippingFrom         Decimal? @db.Decimal(14, 2)
    pickupEnabled            Boolean @default(true)
    pickupInstructions       String  @default("")
    bankTransferEnabled      Boolean @default(false)
    bankTransferInstructions String  @default("")
    notificationEmail        String  @default("")
    updatedAt                DateTime @updatedAt
    @@map("ecommerce_settings")
  }
  ```

- [ ] **F5·2 [t3d] Un producto web agrupa uno o más productos del sistema**
  - Para qué: vender como una sola ficha los productos que son tamaños o modelos de lo mismo.
  - Qué hacer:
    - Endpoints `GET/POST /web-catalog/products`, `GET/PATCH /web-catalog/products/:id`, `PUT /web-catalog/products/:id/members` (`ecommerce:read` / `ecommerce:write`).
    - Reglas: un producto del sistema pertenece a una sola publicación, debe estar activo y tener Venta Directa habilitada.
    - Al cambiar el `slug`, el viejo queda en `WebProductSlug`.
    - Auditoría con `AuditService.record`.
  - Cierra cuando: hay tests de integración de las reglas, del cambio de slug y del rechazo de un producto que ya está en otra publicación.
- [ ] **F5·3 [t3d] Cada producto web ofrece solo los colores elegidos de su filamento**
  - Para qué: mostrar, por ejemplo, 2 colores aunque se pueda imprimir en 5.
  - Qué hacer:
    - `PUT /web-catalog/products/:id/color-options`. Cada opción tiene línea de filamento, colores elegidos y piezas.
    - Por defecto, las piezas son todas las de los miembros cuyo `defaultFilamentId` es esa línea.
    - Validar que la línea esté usada por las piezas elegidas y que cada color sea un hijo **activo** de esa línea.
    - Si un color se desactiva en Insumos, las variantes que lo usan dejan de venderse y el panel lo avisa.
    - Hecho así: el DTO marca el color inactivo (`values[].isActive`) para el aviso del panel, y las vistas de F10·1 no muestran variantes con un color inactivo. Quitar un color de una opción desactiva sus variantes; una opción con variantes que se quita queda inactiva (`WebColorOption.isActive`), igual que un miembro (F5·2). Un miembro que sale de la publicación saca sus piezas de las opciones.
  - Cierra cuando: hay tests que rechazan un color de otra línea, un color inactivo y una pieza de otro producto.
- [ ] **F5·4 [t3d] Un producto web puede tener opciones informativas que no cambian el precio**
  - Para qué: ofrecer "Tipo de hoja" sin crear un producto del sistema por cada valor (D6).
  - Qué hacer: `PUT /web-catalog/products/:id/attributes` (etiqueta + valores ordenados).
  - Cierra cuando: un cuaderno con "Tipo de hoja: Cuadro/Punto" genera variantes por cada valor, con el mismo precio.
  - Hecho así: los valores se asocian por id o por slug (renombrar conserva el id). Un valor o atributo con variantes que se quita queda inactivo y sus variantes dejan de venderse (migración `web_attributes.isActive`). La matriz de combinaciones es un dominio puro (`web-catalog/domain/variant-matrix.ts`) que reusa F5·5: cada miembro se multiplica solo por las opciones de color que pintan sus piezas y por todos los atributos; el precio sale del miembro, así que los atributos no lo cambian.
- [ ] **F5·5 [t3d] Cada combinación vendible tiene su SKU, su disponibilidad y su stock**
  - Para qué: saber exactamente qué se vende, si hay y cuánto tarda en fabricarse.
  - Qué hacer:
    - `POST /web-catalog/products/:id/variants/regenerate`: arma la matriz miembro × valores de cada opción de color × valores de cada atributo, portando `planVariants` (conserva, crea y desactiva; nunca borra una variante con pedidos).
    - SKU nuevo `<SKU del miembro>-VNN` con un contador por miembro, inmutable.
    - `PATCH /web-catalog/variants/:id` para activa, disponibilidad (D9), stock, máximo por pedido, plazo y foto.
    - Portar las reglas de disponibilidad de `storefront/src/domain/catalog.ts` (`variantAvailability`) a un dominio puro con tests.
  - Cierra cuando: regenerar la Trapecio (2 miembros × 4 colores) da 8 variantes; quitar un color desactiva 2 y conservarlo no cambia los SKU.
  - Hecho así: dominios puros `domain/variant-plan.ts` (plan por `selectionKey` + `nextVariantSkus`) y `domain/availability.ts` (D9: `IN_STOCK` / `MADE_TO_ORDER` / `OUT_OF_STOCK` y tope por pedido, 20 por defecto como el sitio). Regenerar reactiva las variantes que vuelven a la matriz (por ejemplo, un color re-agregado) salvo las que el admin sacó de venta a mano (`pausedByAdmin`, migración nueva); prender a mano una variante cuya combinación ya no existe se rechaza. Un color inactivo en Insumos sale de la matriz. Tope de 200 combinaciones por publicación. El DTO de la publicación trae las variantes con su estado de venta.
- [ ] **F5·6 [t3d] Las categorías de la tienda se gestionan aparte de las de precios**
  - Para qué: ordenar la vidriera sin cambiar ningún precio.
  - Qué hacer: CRUD `/web-catalog/categories` (dos niveles, slug, descripción, foto y orden) y la asignación a publicaciones.
  - Cierra cuando: no se puede borrar una categoría con publicaciones o hijas (test).
  - Hecho así: `GET/POST /web-catalog/categories`, `PATCH/DELETE /web-catalog/categories/:id` y `PUT /web-catalog/products/:id/categories`. La foto la sube F6·4 (acá solo se expone `imagePath`). Dos niveles: la madre tiene que ser de primer nivel y una categoría con hijas no puede pasar a ser hija.
- [ ] **F5·7 [t3d] El admin publica u oculta un producto con un botón**
  - Para qué: controlar qué ve el cliente, con un aviso de lo que falta antes de publicar.
  - Qué hacer:
    - `POST /web-catalog/products/:id/publish` y `/hide`. `DRAFT → PUBLISHED ↔ HIDDEN`.
    - Antes de publicar se verifica: slug, al menos 1 foto, al menos 1 variante activa con precio `OK` y descripción.
    - Al publicar se responde con la lista de lo que falta.
    - Cada cambio registra auditoría y un evento `catalog.changed` en el outbox (la tabla llega en F11·3; hasta entonces, un no-op detrás de una interfaz).
  - Cierra cuando: hay tests del checklist y del ida y vuelta publicar → ocultar → publicar.
  - Hecho así: `GET /web-catalog/products/:id/checklist` para que el panel muestre lo que falta antes del clic; `publish` responde 422 con `details.missing`. Una variante cuenta si está activa, su miembro y su producto también, tiene `WebPrice` en `OK` y ningún color inactivo. `publishedAt` es la fecha de la primera publicación. El aviso es `CatalogEvents.changed(tx, {scope: 'product', ids: [slug]})`, hoy `NoopCatalogEvents`.
- [ ] **F5·8 [t3d] Envíos, retiro, transferencia y email de avisos se configuran en el sistema**
  - Para qué: cambiar las condiciones de venta sin tocar el sitio.
  - Qué hacer: `GET/PUT /web-catalog/settings` (`ecommerce:settings`) sobre `EcommerceSettings`.
  - Cierra cuando: un test cubre el guardado y la validación (montos ≥ 0, email válido).
  - Hecho así: se guarda entero (PUT); sin fila, GET devuelve los defaults. Además de montos ≥ 0 con hasta dos decimales y email válido (o vacío), exige los datos de pago si la transferencia está habilitada y que haya retiro o envío. Avisa `catalog.changed {scope: 'settings'}`. Test por HTTP, con el 403 sin `ecommerce:settings`.

**Verificación:** verificación mínima de [t3d]; `route-permissions.spec.ts` cubre las rutas nuevas.

---

### F6 — Fotos en volumen · 8–12 h

> **Objetivo:** subir, ordenar y borrar fotos desde el sistema, guardadas en el volumen `media` (T9).

- [ ] **F6·1 [t3d] Los archivos se guardan en el volumen de forma segura**
  - Para qué: que ninguna ruta armada desde afuera escriba o lea fuera de la carpeta de fotos.
  - Qué hacer: `apps/api/src/common/storage/` con `save`, `delete` y `read` sobre `MEDIA_DIR` (y `PRIVATE_DIR`), con rutas generadas por el sistema y control de _path traversal_.
  - Cierra cuando: un test intenta `../` y falla.
  - Hecho así: `StorageService` global con `save` (carpeta de segmentos `[a-z0-9_-]`, nombre `<uuid>.<ext>` con extensiones permitidas y escritura atómica), `read`, `delete` (idempotente) y `resolveExisting`. Doble control: sobre el texto (sin absolutas, `\`, `\0` ni `..`) y sobre el disco (`realpath` dentro de la raíz, así un enlace simbólico no escapa). `MEDIA_DIR` y `PRIVATE_DIR` entran a la configuración validada, con `./storage/*` por defecto en desarrollo.
- [ ] **F6·2 [t3d] El admin sube, ordena y borra las fotos de un producto**
  - Para qué: gestionar la galería desde el sistema, con fotos livianas para la web.
  - Qué hacer:
    - `POST /web-catalog/products/:id/images` (multipart con `FileInterceptor`, `memoryStorage`, máximo 15 MB y 10 archivos).
    - Verificar el tipo por _magic bytes_ y procesar con `sharp`: WebP, 2000 px como máximo, sin EXIF, guardando ancho y alto.
    - `PATCH …/images/:imageId` (alt, posición, color) y `DELETE` (borra la fila y el archivo).
    - El límite JSON global de `1mb` no aplica a esta ruta.
  - Cierra cuando: hay tests con un JPG real, un archivo `.jpg` que en realidad es texto (rechazado) y uno de 16 MB (rechazado).
  - Hecho así: `FilesInterceptor` (campo `files`, hasta 10, 15 MB c/u, en memoria). `common/storage/images.ts` reconoce JPG/PNG/WebP por sus primeros bytes y convierte con `sharp` (gira según EXIF, máximo 2000 px sin agrandar, WebP calidad 82, sin metadatos, tope de 60 MP contra bombas de descompresión); lo reusa F6·4. Si una foto del lote no sirve, no se guarda ninguna. Tope de 30 fotos por publicación. Reordenar mueve la foto y renumera la galería; la foto de un color tiene que ser de un color ofrecido. `sharp` probado en la imagen Alpine de la API.
- [ ] **F6·3 [t3d] El panel muestra las fotos subidas**
  - Para qué: ver la galería mientras se arma la publicación.
  - Qué hacer: `GET /web-catalog/media/*` autenticado (`ecommerce:read`), con `Cache-Control` privado.
  - Cierra cuando: el panel muestra una foto subida.
  - Hecho así: `WebMediaController` sirve solo `.webp` del volumen con `resolveExisting` (mismo control de path traversal), `Cache-Control: private, max-age=86400, immutable` (el nombre es un uuid). El panel la pide como `/api/web-catalog/media/<path>` por su proxy, que ya es binario y queda fuera del límite de cuerpo de `proxy.ts`. Probado de punta a punta en el ecosistema por `sistema.localhost` con la sesión del admin: subida, WebP 2000×1333 de vuelta, el archivo en el volumen `media` y el sitio lo ve de solo lectura. En [infra], `make dev` pasa `-V` para que una dependencia nueva (sharp) llegue a los `node_modules` de desarrollo.
- [ ] **F6·4 [t3d] Cada categoría de la tienda tiene su foto**
  - Para qué: armar las tarjetas de categoría de la vidriera.
  - Qué hacer: lo mismo en `/web-catalog/categories/:id/image`.
  - Cierra cuando: hay un test de subida y reemplazo, y el archivo viejo se borra.
  - Hecho así: `POST /web-catalog/categories/:id/image` (campo `file`, misma conversión que F6·2, en `categories/<id>/<uuid>.webp`) y `DELETE` para quitarla. El archivo viejo se borra después de guardar el nuevo; borrar la categoría también borra su foto.

**Verificación:** verificación mínima de [t3d]; con el ecosistema arriba, el archivo aparece en el volumen `media`.

---

### F7 — Precio publicado = Venta Directa · 8–12 h

> **Objetivo:** que el precio web sea siempre el de Venta Directa a cliente normal, cantidad 1 (T5),
> sin cargarlo a mano.

- [ ] **F7·1 [t3d] El precio web es el de Venta Directa a cliente normal**
  - Para qué: un solo precio de venta, el mismo que cotiza el sistema.
  - Qué hacer:
    - `WebPriceService.computeFor(productId)` usa `PricingService.forProduct` y toma el bloque `directa`: `base.finalPrice` o el tier con `minQty = 1`; en KEYCHAIN, la banda 1–4.
    - Si no hay bloque (Directa deshabilitada) o no hay markup, guarda `NO_PRICE` con el motivo.
    - `inputsHash` sirve para no escribir cuando nada cambió.
  - Cierra cuando: un test compara el precio publicado con el que muestra `GET /products/:id/prices` para un producto sin escalas, uno con escalas y un llavero.
  - Hecho así: `WebPriceService.computeFor` y `refresh(productId, cause)`. El bloque es el del canal `DIRECT_SALE` (si hubiera dos, el de slug `directa`). Motivos de `NO_PRICE`: Directa deshabilitada, categoría sin markup, escalas que no arrancan en 1, falta de comisión, o el mensaje del costeo (pieza sin filamento, insumo sin precio). `inputsHash` cubre precio, markup, comisión y carga impositiva; el historial se escribe solo si cambia el precio o el estado.
- [ ] **F7·2 [t3d] El precio web se actualiza solo cuando cambia un costo o un markup**
  - Para qué: no tener que acordarse de actualizar la web cada vez que sube un insumo.
  - Qué hacer:
    - Después de cada escritura de la lista de §4.3 (al confirmarse la transacción), llamar a `WebPriceService.recomputePublished()` con _debounce_ de 2 s. Son unas decenas de productos, así que se recalculan todos los que están en alguna publicación, **también en borrador**: publicar exige precio `OK` (F5·7), así que un borrador sin precio calculado no se podría publicar nunca. Sumar el recálculo del producto al agregarlo como miembro (F5·2).
    - Sumar un cron de respaldo cada 10 min y un botón "Recalcular precios" (`ecommerce:write`).
    - Si algún precio cambió, registrar `WebPriceHistory` y emitir `catalog.changed`.
  - Cierra cuando: cambiar el precio vigente de "PLA Genérico" actualiza en menos de 5 s el precio publicado de todos los productos que lo usan (test de integración con el reloj controlado).
  - Hecho así: las 15 escrituras de §4.3 llevan `@AffectsPrices('<causa>')`; un interceptor global avisa al `PriceInputsBus` (rxjs) cuando el handler termina bien, así los módulos de costos no dependen de la tienda. `WebPriceRecalcService` escucha con debounce de 2 s (junta las causas), corre un recálculo a la vez, tiene el cron de 10 min y el botón `POST /web-catalog/prices/recompute`. Avisa `catalog.changed` con los slugs de las publicaciones afectadas. El reloj del debounce es inyectable (`RECALC_TIMER`) para el test. Agregar un producto a una publicación le calcula el precio en el momento.
- [ ] **F7·3 [t3d] Se ve el historial de precios de cada producto**
  - Para qué: saber cuándo y por qué cambió un precio.
  - Qué hacer: `GET /web-catalog/prices/:productId/history`.
  - Cierra cuando: el endpoint devuelve el precio actual y los últimos cambios con su causa (test). ~~el panel muestra los últimos cambios con su causa~~ → pasa a F8·4 (pestaña Publicación), que es donde está la pantalla.
  - Hecho así: devuelve estado, precio, motivo, fecha de cálculo y los últimos 50 cambios del más nuevo al más viejo (2026-10-28: el criterio de panel se movió a F8·4 porque la ficha de la publicación todavía no existe).
- [ ] **F7·4 [t3d] Un producto sin precio no se puede publicar y el panel dice por qué**
  - Para qué: que la tienda nunca muestre un producto sin precio.
  - Qué hacer: el listado de publicaciones marca las variantes sin precio y por qué ("Venta Directa deshabilitada", "La categoría no tiene markup").
  - Cierra cuando: un producto sin markup no se puede publicar y el mensaje dice cómo resolverlo.
  - Hecho así: los motivos de `NO_PRICE` dicen qué tocar ("…: cargalo en Categorías"). El checklist suma `detail` y el 422 nombra cada producto sin precio con su motivo. El listado (`GET /web-catalog/products`) trae `priceMin`/`priceMax`, `activeVariantCount` y `alerts` (`NO_PRICE`, `INACTIVE_COLOR`, `NO_IMAGES`, `NO_VARIANTS`), y cada miembro de la ficha su `priceState`, `price` y `priceReason`: F8·3 solo los muestra.

**Verificación:** verificación mínima de [t3d].

---

### F8 — Panel "Tienda online" · 24–36 h

> **Objetivo:** que el admin gestione toda la tienda desde tienda3d sin tocar la base. El punto de
> entrada es la ficha del producto, con el botón de visibilidad.

- [ ] **F8·1 [t3d] El panel tiene los componentes de interfaz que necesita la tienda**
  - Para qué: armar las pantallas nuevas con el mismo estilo que el resto del sistema.
  - Qué hacer: `components/ui/{dialog,tabs,switch,textarea,select,badge}.tsx`, con el mismo estilo que los existentes (cva y tokens de `theme/tokens.css`).
  - Cierra cuando: se usan en F8·2–F8·6, y `product-editor.tsx` puede seguir con sus nativos.
  - Hecho así: propios, como `confirm-dialog` y `checkbox` (sin sumar Radix): `Dialog` (Escape, clic afuera, foco atrapado y devuelto, z-80 debajo del confirm), `Tabs` (tablist/tab/tabpanel, flechas, Home/End, controlado o no), `Switch` (`role="switch"`), `Select` nativo con el estilo de `Input`, `Textarea` y `Badge` con cva (`success`, `warning`, `destructive`…). Se mergea antes de las pantallas para que F8·2–F8·6 los usen; el uso se verifica en cada una.
- [ ] **F8·2 [t3d] Desde la ficha del producto se publica u oculta en la tienda**
  - Para qué: gestionar la tienda desde el lugar donde ya se trabaja cada producto.
  - Qué hacer:
    - Crear `productos/[id]/product-web-section.tsx` y renderizarla en `productos/[id]/page.tsx`, debajo del editor. Es visible con `ecommerce:read` y editable con `ecommerce:write`, con su propio `useEditMode`.
    - Muestra: la publicación a la que pertenece y su estado, el **interruptor "Visible en la tienda"** (publica u oculta la publicación y muestra el checklist si falta algo), el precio publicado y su estado, el link al editor y "Ver en la tienda".
    - Si el producto no está publicado: botón **"Crear publicación con este producto"**, que precarga nombre y descripción.
  - Cierra cuando: desde la ficha de "Lina" se crea la publicación, se completa, se hace visible y se oculta, sin salir del flujo.
  - Hecho así: `GET /web-catalog/by-product/:productId` devuelve la publicación del producto (o null), su checklist y el precio publicado. La sección no usa `useEditMode`: el interruptor y "Crear publicación" actúan en el momento. Si falta algo, el interruptor queda deshabilitado y la sección lista qué falta y cómo resolverlo, con el link para completarla. Recorrido con Playwright en el ecosistema, sin errores: producto "Lámpara Lina" → crear publicación (precarga nombre y descripción) → colores, variantes y foto en el editor → visible → oculta ([captura](anexos/capturas/f8-2-ficha-visible.jpg)); el precio publicado coincide con el de Venta Directa del panel de precios. En [infra], `TSC_WATCHFILE=DynamicPriorityPolling` en la API de desarrollo: sin eso no veía los cambios de `@tienda3d/shared` y seguía con el código viejo.
- [ ] **F8·3 [t3d] El admin ve todas las publicaciones con sus alertas**
  - Para qué: detectar de un vistazo qué falta publicar o corregir.
  - Qué hacer: `/tienda-online/publicaciones` con foto, nombre, estado, rango de precio, variantes activas/total, alertas (sin precio, color inactivo, sin fotos) y filtro por estado.
  - Cierra cuando: las publicaciones se ven con sus alertas (probado con publicaciones de prueba en el ecosistema). ~~las 13 publicaciones migradas (F9) se ven con sus alertas~~ → pasa a la verificación de F9, que depende de D12.
  - Hecho así: `tienda-online/publicaciones` (lista con portada por el proxy de medios, estado, alertas, rango de precio y variantes activas/total; filtro por estado y búsqueda; alta en diálogo que lleva al editor de F8·4). `GET /web-catalog/products` suma `coverImagePath`. En el menú, "Resumen" se marca solo en su ruta exacta (`exact` en `NavItem`).
- [ ] **F8·4 [t3d] El admin arma una publicación completa: contenido, variantes, fotos y categorías**
  - Para qué: cargar y mantener un producto web sin tocar la base.
  - Qué hacer: `/tienda-online/publicaciones/[id]` con pestañas:
    - **Contenido**: nombre, slug, resumen, descripción con vista previa del formato simple y SEO.
    - **Variantes**: miembros con su etiqueta, opciones de color (línea, colores elegidos con swatches y piezas), atributos, matriz generada con edición en línea de activa, disponibilidad, stock, máximo y plazo.
    - **Fotos**: subir, arrastrar para ordenar, alt, asociar a un color y borrar con confirmación.
    - **Categorías**.
    - **Publicación**: checklist, historial de precios y link a la vista en el sitio.
  - Cierra cuando: se arma la Trapecio (2 productos del sistema, 4 colores, fotos por color) de punta a punta, y la pestaña Publicación muestra los últimos cambios de precio con su causa (criterio que viene de F7·3).
  - Hecho así: se hizo antes que F8·2, porque el criterio de F8·2 ("se completa…") necesita este editor. Recorrido automatizado con Playwright en el ecosistema (`sistema.localhost`), sin errores de consola: alta desde el listado, 2 productos del sistema con etiqueta "Tamaño", 4 colores, 8 variantes con SKU `-V01…-V04` por producto, 2 fotos asociadas a Blanco y Negro, descripción con vista previa, publicar (checklist completo) y ocultar; la pestaña Publicación muestra el historial de precios con su causa. Capturas: [variantes](anexos/capturas/f8-4-1-variantes.jpg), [fotos](anexos/capturas/f8-4-2-fotos.jpg), [publicación](anexos/capturas/f8-4-5-publicada.jpg). Al pasar se corrigió `formatDateTime` del panel: el formato es-AR por defecto es de 12 h sin "a. m./p. m." y las 13:14 se veían como 01:14 en todo el sistema (ahora `hourCycle: 'h23'`).
- [ ] **F8·5 [t3d] El admin organiza las categorías de la tienda**
  - Para qué: definir cómo se navega la vidriera.
  - Qué hacer: `/tienda-online/categorias` con árbol, alta y edición en diálogo, foto y orden.
  - Cierra cuando: se crea "Lámpara > Lámpara de mesa" con foto.
  - Hecho así: lista en árbol (madre y sus hijas con sangría) con foto, slug, cantidad de publicaciones y orden; alta y edición en `Dialog` (nombre, slug opcional, madre de primer nivel, descripción, orden, activa); foto por categoría con el mismo flujo de F6·4; borrar con confirmación (el 409 de la API explica por qué no). Recorrido con Playwright en el ecosistema, sin errores ([captura](anexos/capturas/f8-5-categorias.jpg)).
- [ ] **F8·6 [t3d] El admin cambia las condiciones de venta de la tienda**
  - Para qué: actualizar envíos, retiro y transferencia sin depender de un desarrollador.
  - Qué hacer: `/tienda-online/ajustes` (envíos, retiro, transferencia y email de avisos).
  - Cierra cuando: el formulario guarda y valida contra la API (recorrido en el ecosistema). ~~guardar cambia lo que muestra el checkout (después de F12)~~ → pasa a la verificación de F12, que es cuando el sitio lee `store_settings`.
  - Hecho así: formulario con `useEditMode` (Editar / Cancelar / Guardar) visible con `ecommerce:settings`; los montos se escriben como en Argentina ("4.500" son cuatro mil quinientos, "4.500,50" con decimales). Recorrido con Playwright: transferencia sin datos rechazada con el mensaje de la API, guardado y persistido al recargar ([captura](anexos/capturas/f8-6-ajustes.jpg)). Al pasar, `handleApiError` muestra el detalle de validación de la API cuando es un mensaje propio en castellano (antes solo "Validación fallida"); los mensajes por defecto de zod, en inglés, siguen mostrando el genérico.
- [ ] **F8·7 [t3d] Las pantallas de la tienda usan los mismos tipos que la API**
  - Para qué: que un cambio en la API que rompa el panel se detecte al compilar.
  - Qué hacer: las pantallas nuevas usan los DTOs de `packages/shared` y no los redeclaran.
  - Cierra cuando: `grep` no encuentra tipos `Web*Dto` declarados en `apps/web`.
  - Hecho así: no hay ninguno, y `pnpm verify` lo controla en cada corrida (paso "tipos de la tienda"): una declaración `interface Web…Dto` / `type Web…Dto =` (también `EcommerceSettingsDto` y `SystemProductWebDto`) en `apps/web` corta la verificación.

**Verificación:** verificación mínima de [t3d], y un recorrido manual del admin con capturas en la bitácora.

---

### F9 — Migración del catálogo actual · 6–10 h

> **Objetivo:** que todo lo que hoy muestra el sitio exista en el sistema, conciliado con la dueña.
> D12 definida el 2026-10-28. **F9·1 y F9·2 se corren solo en local** (OK de Pablo: la base de este
> equipo no es la del sistema en uso). **F9·3 espera el dump de la base real** (Camila), al final.

- [ ] **F9·1 [t3d] El sistema tiene cargados los colores que se venden hoy**
  - Para qué: ofrecer en la tienda los mismos colores que ya conocen los clientes.
  - Qué hacer: cargar como hijos de la línea que indique la dueña (por defecto "PLA Genérico") los colores de §4.8 que falten, con su `colorHex`, desde el panel de Insumos o con un script idempotente. La tienda no ofrece colores que no estén en el sistema (D12).
  - Cierra cuando: `GET /materials?type=FILAMENT` devuelve los 11 colores.
  - Hecho así: `scripts/store-colors.ts` (`pnpm store:colors [--line PLA-GENERICO] [--dry-run]`) con la lógica pura en `src/modules/catalog-import/store-colors.ts` (copiada en la imagen, para correrlo también en producción). Compara por nombre sin tildes ni mayúsculas; crea lo que falta como en el alta desde Insumos (hereda unidad y marca) y completa el código vacío; un código distinto o un color dado de baja los informa y no los toca. En el ecosistema, sobre la copia de la base local: 10 agregados y el Blanco ya estaba; la segunda corrida no cambia nada y `GET /materials?type=FILAMENT` devuelve los 11 en PLA Genérico. Al copiar la base apareció que el seed, que el ecosistema corre en cada arranque, pisaba los canales de sistema (renombró "Contado S/F" a "Efectivo") y agregaba el producto de demo: ahora solo asegura lo estructural de los canales y la demo va solo en una base sin productos (test en `prisma/seed.int-spec.ts`).
- [ ] **F9·2 [t3d] El catálogo actual de la web pasa al sistema sin perder nada**
  - Para qué: lanzar la tienda nueva con los mismos productos, fotos y textos.
  - Qué hacer:
    - `apps/api/scripts/import-storefront-catalog.ts` lee `storefront/prisma/seed/catalog.json` y `media/` y mapea por la tabla conciliada.
    - Crea publicaciones, miembros, opciones de color con los colores que tiene cada producto, atributos, variantes (con el SKU viejo en `legacySku`), fotos copiadas al volumen, categorías web, contenido y SEO.
    - Las disponibilidades se copian del storefront.
    - Opción `--dry-run` con reporte. Es idempotente (vuelve a correr sin duplicar).
  - Cierra cuando: el dry-run no tiene errores, y la importación deja publicaciones y variantes equivalentes a §4.8 (13 y 52, salvo lo que cambie la conciliación).
  - Hecho así: la lógica pura en `src/modules/catalog-import/storefront-catalog.ts` (formato de `catalog.json` copiado del sitio, plan por publicación y sus errores) y la tabla conciliada de §4.8 en `catalog-mapping.ts`, que es lo que se edita en F9·3. `StorefrontCatalogImporter` crea todo con los servicios del panel (reglas, auditoría, precios y avisos): miembros, opción de color de la línea de F9·1, opciones informativas, variantes regeneradas y emparejadas con las de la web (disponibilidad según D9, stock, tope por pedido, foto y SKU viejo en `legacySku`), fotos en orden con su texto alternativo y, si solo las usa un color, atadas a ese color, y categorías (se reusan por slug). Idempotente: no toca una publicación que ya existe con ese slug (actual o viejo); si una falla a mitad de camino se borra entera, con sus fotos. Termina oculta si pasa el checklist (sin pasar por la tienda: `publishedAt` queda para la primera publicación real, F12) y en borrador si no. El comando vive en `src/` (`import-storefront-catalog.cli.ts`) y no en `scripts/`, porque necesita la app compilada: tsx no emite la metadata de decoradores que usa la inyección de Nest, y así corre también en la imagen de producción (F20·1 repite F9): `node dist/modules/catalog-import/import-storefront-catalog.cli.js --from <seed> [--dry-run]`. En el ecosistema, sobre la copia de la base local: la simulación sin errores y la importación dejó 13 publicaciones (11 ocultas y listas, 2 en borrador), 48 variantes (las 52 de la web menos las 4 de Noche/Día y Riso, que no tienen producto en el sistema y quedan con contenido y fotos para F9·3), 64 fotos (11 atadas a un color) y 5 categorías; la segunda corrida no cambia nada ([captura](anexos/capturas/f9-2-publicaciones.jpg)). Peso y medidas de la web no se importan: el envío es tarifa plana (F5·8).
- [ ] **F9·3 [t3d] La dueña ve cómo cambia cada precio antes de publicar**
  - Para qué: ajustar markups en el sistema si algún precio nuevo no le cierra.
  - Qué hacer:
    - **Al final, con el dump de la base real del sistema** (lo pide Pablo a Camila): restaurarlo en el ecosistema, volver a correr F9·1 y F9·2 contra esos datos y conciliar las diferencias de §4.8 (TPK/PTK, Noche/Día, Riso, 380/390).
    - Comparar por variante el precio web actual contra el precio publicado nuevo (Venta Directa), con la diferencia en pesos y en porcentaje.
  - Cierra cuando: el reporte está entregado y la dueña confirma o pide ajustar markups o categorías **en el sistema** (no en la web).

**Verificación:** recorrido del panel con las 13 publicaciones en estado `HIDDEN`, y el listado de F8·3 las muestra con sus alertas (criterio que viene de F8·3). Se publican recién en F12.

---

### F10 — Contrato de lectura · 8–12 h

> **Objetivo:** que el sitio pueda leer solo lo publicado, con un usuario que no puede ver ni
> escribir nada más (T3).

- [ ] **F10·1 [t3d] El sitio ve solo lo publicado, a través de vistas**
  - Para qué: que la tienda no pueda leer costos, proveedores ni datos internos.
  - Qué hacer: migración SQL con las vistas de §5.4, `WITH (security_barrier)`, filtrando `status = 'PUBLISHED'`, producto del sistema activo, miembro activo, opción de color activa con sus colores activos en Insumos (F5·3) y precio `OK`. Montos en centavos (`(price * 100)::int`).
  - Cierra cuando: la migración aplica en limpio, y una publicación oculta, un producto archivado, una variante con un color inactivo o una variante sin precio no aparecen.
  - Hecho así: migración SQL `storefront_v1_views` con las ocho vistas de §5.4 (`security_barrier`). Semántica: `products` exige al menos una variante a la venta; `variants` filtra también opción de color y atributo inactivos o un color que salió de la opción; `member_value_key` es el id del miembro; `available_quantity` es el stock (null si es a pedido); `max_per_order` toma 20 por defecto; `sort` numera las variantes de cada publicación; `variant_options` incluye el tamaño solo si hay más de uno a la venta (los atributos usan el slug del valor como clave); una categoría hija se ve si su madre está activa; `store_settings` siempre devuelve una fila. Prisma no ve drift (las vistas viven fuera de `public`). Test `storefront-views.int-spec.ts` con el dueño de la base; el lector se prueba en F10·3.
- [ ] **F10·2 [t3d] El usuario de lectura del sitio queda configurado en cada migración**
  - Para qué: que una actualización del sistema no corte la lectura de la tienda.
  - Qué hacer: `db/grants.sql` idempotente, corrido por `tienda3d-migrate` después de `migrate deploy`, con `GRANT USAGE` + `SELECT ON ALL TABLES IN SCHEMA storefront_v1` y los ajustes del rol de §5.3. El rol lo crea el init de infra (F3·2); los tests lo crean en su setup.
  - Cierra cuando: después de una migración nueva, el lector sigue leyendo sin pasos manuales.
  - Hecho así: `prisma/grants-reader.sql` (al lado de `grants.sql`, no en `db/`): `USAGE` + `SELECT` en `storefront_v1`, default privileges para las vistas nuevas y `REVOKE` de todo `public`. `scripts/migrate.sh` lo aplica si está `READER_DB_ROLE` (en [infra], `tienda3d-migrate` lo pasa). Los tests crean `storefront_reader_test` con los mismos ajustes de rol y prueban que una vista nueva se lee sin tocar nada y que una recreada vuelve a leerse al reaplicar. En el ecosistema, como `storefront_reader`: `search_path = storefront_v1`, lee las vistas y `public` da _permission denied_.
- [ ] **F10·3 [t3d] Hay pruebas automáticas de que el usuario de lectura no ve nada más**
  - Para qué: detectar cualquier fuga de datos antes de que llegue a producción.
  - Qué hacer: `apps/api/test/storefront-contract.int-spec.ts` conecta como `storefront_reader` y verifica:
    - (a) puede leer cada vista;
    - (b) `SELECT` en `public.users`, `public.supplier_materials`, `public.customers`, `public.quotes` y `public.web_products` da _permission denied_;
    - (c) `INSERT`/`UPDATE` fallan;
    - (d) las columnas de cada vista coinciden con un snapshot;
    - (e) lo oculto no aparece.
  - Cierra cuando: los tests están en verde en `pnpm verify`.
  - Hecho así: `test/storefront-contract.int-spec.ts` como `storefront_reader_test`: (a) lee las ocho vistas sin calificar el esquema (search*path); (b) \_permission denied* en `users`, `supplier_materials`, `customers`, `quotes`, `web_products` y `web_prices`; (c) no escribe ni en tablas ni a través de vistas, ni crea objetos; (d) las columnas y tipos de cada vista están escritos en el test (no un snapshot autogenerado, para que cambiar el contrato sea explícito); (e) un borrador listo para vender no aparece, publicado sí y oculto de nuevo no.
- [ ] **F10·4 [t3d][sf] El contrato de lectura está documentado**
  - Para qué: que el sitio pueda evolucionar leyendo solo ese documento.
  - Qué hacer: escribir `docs/contrato-storefront-v1.md` (vistas, columnas, semántica, versionado y vectores de prueba de la firma de F11) y reemplazar `storefront/docs/integracion-tienda3d.md` por un link a él.
  - Cierra cuando: el documento cubre conexión, las ocho vistas con columnas y semántica, versionado y los vectores de la firma, y el doc viejo del sitio apunta a él. ~~el storefront implementa F12 leyendo solo ese documento~~ → pasa a la verificación de F12.
  - Hecho así: [docs/contrato-storefront-v1.md](../contrato-storefront-v1.md). Los vectores de prueba de la firma se calcularon con Node y se verificaron con openssl (uno con tildes fija UTF-8). En [sf], `storefront/docs/integracion-tienda3d.md` apunta al contrato y el README también.

**Verificación:** verificación mínima de [t3d], incluidos los tests de contrato.

---

### F11 — Integración entre sistemas · 12–18 h

> **Objetivo:** que los dos sistemas se hablen de forma autenticada, firmada, idempotente y con
> reintentos (§5.5).

- [ ] **F11·1 [t3d] Solo el sitio puede llamar a la API de integración del sistema**
  - Para qué: que nadie más pueda registrar pedidos ni clientes en el sistema.
  - Qué hacer:
    - Tabla `integration_clients` y guard `IntegrationAuthGuard` (Bearer, SHA-256, `timingSafeEqual`, alcances), con throttler propio.
    - Comando `pnpm integration:issue-key <nombre>` que imprime la clave una sola vez, y `integration:revoke`.
    - Rutas bajo `/api/integrations/storefront/v1`.
    - El proxy de `apps/web` devuelve 404 para `/api/integrations/*`.
  - Cierra cuando: sin clave da 401, con clave revocada da 401, con alcance insuficiente da 403, y por `sistema.localhost` da 404.
  - Hecho así: modelo `IntegrationClient` (hash SHA-256, prefijo para reconocerla, alcances, `lastUsedAt` cada minuto como mucho, `revokedAt`); `IntegrationAuthGuard` compara contra todas las claves activas en tiempo constante; `@IntegrationScopes(...)` reemplaza a `@Permissions` y `route-permissions.spec` exige que vivan bajo `/integrations`; cupo propio de 600/min. Comando `scripts/integration-key.ts` (`issue`, `register` desde stdin para el secreto `storefront_api_key` de infra, `revoke`, `list`), copiado en la imagen. Primera ruta: `GET /integrations/storefront/v1/ping`. Probado en el ecosistema: por la red interna con clave 200 y sin clave 401; por `sistema.localhost` y `tienda.localhost`, 404. En desarrollo, un cambio del schema de Prisma necesita reiniciar `tienda3d-api` (el cliente se genera al arrancar).
- [ ] **F11·2 [t3d][sf] Los avisos entre los sistemas van firmados**
  - Para qué: que un aviso falso o repetido no cambie un pedido.
  - Qué hacer: funciones `signEvent` / `verifyEvent` en cada repo (formato de §5.5), con los mismos vectores de prueba del documento de contrato.
  - Cierra cuando: los dos repos pasan los mismos vectores.
  - Hecho así: `apps/api/src/common/integration-auth/event-signature.ts` y `storefront/src/server/events/signature.ts`, idénticas: `verifyEvent` devuelve el motivo (`missing`, `malformed`, `stale`, `bad-signature`), acepta varios secretos para rotar y compara en tiempo constante. Los dos tests usan los tres vectores del contrato, más cuerpo alterado, otro secreto, ventana de ±300 s y rotación.
- [ ] **F11·3 [t3d] Los avisos del sistema al sitio se reintentan hasta llegar**
  - Para qué: que un corte del sitio no haga perder un cambio de estado.
  - Qué hacer:
    - Tabla `outbox_events`. La escritura del evento va en la misma transacción que el cambio.
    - Reemplazar `NoopCatalogEvents` (F5·7) por el escritor del outbox, y emitir `catalog.changed` también desde los cambios a publicaciones publicadas (contenido, slug con el viejo incluido, miembros, opciones, variantes, categorías, fotos) y de los ajustes (`scope: 'settings'`).
    - Despachador con `@nestjs/schedule` cada 15 s, con backoff y `lastError`.
    - Alerta en el panel si un evento lleva más de 1 h sin entregarse.
  - Cierra cuando: con el storefront apagado, un `catalog.changed` queda pendiente y se entrega al prenderlo.
  - Hecho así: modelo `OutboxEvent` (id uuid = `X-TP-Event-Id`, intentos, próximo intento, último error, entregado, abandonado). `OutboxCatalogEvents` reemplaza al no-op y escribe en la transacción del cambio; `CatalogEvents.productChanged` avisa solo si la publicación está publicada (con el slug viejo si cambió) y lo llaman miembros, contenido, opciones, atributos, variantes, fotos y categorías de la publicación; las categorías avisan `scope: 'catalog'`, igual que el recálculo de precios disparado por un cambio del sistema (cubre también un producto archivado o un color desactivado). `OutboxDispatcher` cada 15 s, cuerpo `{"event": tipo, ...payload}` firmado con F11·2, backoff 30 s→1 h y abandono a las 48 h; sin `EVENTS_SECRET_T3D_TO_SF` no manda nada. Alerta en el layout de la tienda (`GET /web-catalog/outbox`) si hay avisos de más de 1 h o abandonados. Test con un receptor HTTP real que se apaga y se prende. En el ecosistema el aviso sale firmado y queda en reintento con `HTTP 404` hasta que el sitio tenga el receptor (F11·5).
- [ ] **F11·4 [t3d] El sistema no procesa dos veces el mismo aviso**
  - Para qué: que un reintento no duplique pedidos ni clientes.
  - Qué hacer: tabla `inbound_events`. Los endpoints de §5.5 deduplican por `eventId` o `externalId`.
  - Cierra cuando: mandar dos veces el mismo evento produce un solo efecto (test).
  - Hecho así: tabla `inbound_events` (`source` + `key` únicos, respuesta guardada) e `InboundEventsService.once(fuente, clave, efecto)`, global: reserva la clave y aplica el efecto en la misma transacción. Un reintento devuelve la respuesta guardada; dos llamadas simultáneas dan un solo efecto (la segunda espera el índice único); si el efecto falla, la clave no queda tomada. Los endpoints de §5.5 (F13–F15) lo usan con `eventId` o `externalId`.
- [ ] **F11·5 [sf][infra] El sitio recibe avisos y reintenta los suyos**
  - Para qué: que del lado del sitio tampoco se pierda ni se duplique nada.
  - Qué hacer:
    - `src/app/api/internal/events/route.ts` (verifica firma y ventana, deduplica en `inbound_events`).
    - Worker `src/worker/index.ts` (mismo `Dockerfile`, comando `node dist/worker.js` o `pnpm worker`) con su outbox, el envío de mails pendientes y la limpieza de sesiones y tokens vencidos.
    - Servicio `storefront-worker` en el compose de infra.
  - Cierra cuando: con tienda3d apagado, un `customer.upserted` queda pendiente y se entrega al prenderlo; una firma inválida da 401.
  - Hecho así: en [sf], tablas `inbound_events` (dedup por `X-TP-Event-Id`) y `outbox_events` (llamadas a la API de integración con `Idempotency-Key`), `POST /api/internal/events` (firma y ventana de F11·2 con `src/domain/inbound-event.ts`; un tipo desconocido se confirma y se ignora; si el manejador falla no se registra y tienda3d reintenta), `enqueueCall(tx, …)` para F13–F15 y el worker `pnpm worker` (`src/worker/`, sin `server-only`: su propio cliente de base) que entrega con la clave del sitio, con el backoff de `src/domain/outbox.ts`, y borra sesiones del panel vencidas. La firma pasó a `src/domain/event-signature.ts` (es pura). En [infra], servicio `storefront-worker` (imagen `tools`; en desarrollo, el código montado), `EVENTS_SECRET_T3D_TO_SF_FILE` en el sitio y `STOREFRONT_API_KEY_FILE` en `tienda3d-migrate`, que registra su hash con `integration-key.ts register` ([t3d] `migrate.sh`). El `customer.upserted` se probó contra un tienda3d de mentira que se apaga y se prende (el endpoint real llega en F13). Los mails pendientes pasan al worker con los pedidos (F14): hoy el sitio los manda en el momento.
- [ ] **F11·6 [sf] Un cambio en el panel se ve en la tienda en segundos**
  - Para qué: que lo publicado sea lo que ve el cliente.
  - Qué hacer: `catalog.changed` → `revalidateTag(CATALOG_TAG | productTag(slug) | SETTINGS_TAG)`, con un `cacheLife` de respaldo de 5 minutos.
  - Cierra cuando: un cambio en el panel se ve en el sitio en menos de 5 s.
  - Hecho así: en [sf], el manejador de `catalog.changed` revalida con `revalidateTag(…, { expire: 0 })` (la próxima visita ya lee lo nuevo): `product` → la ficha de cada slug y los listados, `catalog` → todo el catálogo, `settings` → los ajustes; un aviso que no se entiende revalida todo (regla pura `catalogChangeTargets`). El respaldo de 5 minutos es el `CATALOG_CACHE` de F12·2. En [t3d] hizo falta un cambio: el dispatcher entregaba cada 15 s, así que `enqueue` ahora lo despierta a los 300 ms (`soon`, uno a la vez; si la transacción todavía no se confirmó, el aviso sale en el ciclo siguiente) y un despacho pedido mientras corre otro se repite al terminar. Medido en el ecosistema: un cambio del resumen de la Trapecio desde la API del panel se vio en la ficha a los 2,4 s, y un cambio de las instrucciones de retiro en _Ajustes_ se vio en el checkout a los 0,9 s (el criterio que F12 traía de F8·6); los dos se restauraron.

**Verificación:** verificación mínima de los dos repos, más una prueba manual con el ecosistema y un
contenedor apagado.

---

### F12 — El sitio lee el catálogo del sistema · 12–18 h

> **Objetivo:** que el storefront muestre solo lo que publica el sistema, sin catálogo ni panel
> propios (T2, T3).

- [ ] **F12·1 [sf] El sitio lee el catálogo del sistema**
  - Para qué: tener la base para que la tienda muestre lo que publica el sistema.
  - Qué hacer:
    - `src/server/catalog/reader.ts`, con un `pg.Pool` separado (`TIENDA3D_READER_URL` desde archivo y un máximo de 5 conexiones).
    - Consultas a las vistas con validación zod en el borde.
    - Mapeo a los tipos existentes (`ProductView`, `ProductCardView`, opciones y valores), donde miembros, colores y atributos se vuelven opciones.
  - Cierra cuando: hay tests unitarios del mapeo con filas de ejemplo (Trapecio y un cuaderno con atributos).
  - Hecho así: hecho leyendo solo el contrato. En [sf], `src/domain/storefront-v1.ts` tiene los esquemas zod de las ocho vistas y el mapeo puro a `ProductView`, `ProductCardView` y `CategoryView`: las opciones salen de `variant_options` agrupadas por `option_key` (el tamaño primero, después los colores y las informativas, en el orden del sistema), y la disponibilidad sigue la tabla D9 (`MADE_TO_ORDER` se muestra como "Se fabrica a pedido"). Las fotos se sirven en `/media/<path>` (F12·3), y la de categoría va sin medidas porque se muestra con `fill`. `src/server/catalog/reader.ts` usa un `pg.Pool` propio (máximo 5, `TIENDA3D_READER_URL` o `_FILE`), valida cada fila en el borde (si una vista no cumple el contrato, el error lo dice) y lee los `timestamp` como UTC. Tests con filas de una Trapecio (dos tamaños y colores) y un cuaderno con "Tipo de hoja". Además, con la Trapecio y el Army publicados en el ecosistema, las ocho vistas reales pasan los esquemas como `storefront_reader` y el mapeo arma sus tarjetas y fichas.
- [ ] **F12·2 [sf] Las páginas de la tienda muestran lo publicado en el sistema**
  - Para qué: un solo catálogo para el sistema y la web.
  - Qué hacer: `server/catalog/queries.ts` y `server/settings.ts` pasan a leer las vistas, manteniendo `"use cache"` + `cacheTag` y leyendo primero los datos dinámicos (regla de Cache Components del `CLAUDE.md`).
  - Cierra cuando: `pnpm build` funciona sin base, y las páginas de tienda, categoría y producto muestran lo publicado.
  - Hecho así: `getProductCards`, `getProduct`, `getCategories` y `getStoreSettings` mantienen su firma y su `"use cache"` + `cacheTag`, pero leen las vistas con el lector de F12·1; la caché vence a los 5 minutos (`CATALOG_CACHE`), el respaldo del contrato por si se pierde un aviso. La ficha usa `seo_title`/`seo_description` cuando hay. En [infra], el sitio recibe `TIENDA3D_READER_URL_FILE` (secreto `storefront_reader_database_url`). `pnpm build` pasa sin ninguna base configurada. En el ecosistema, con la Trapecio y el Army publicados, `/tienda/`, las categorías, las fichas y el sitemap muestran solo esas dos; una publicación oculta da el 404 de la tienda. Hasta F12·6 el carrito sigue con las variantes propias del sitio, y hasta F12·5 el `docker compose` suelto de [sf] no tiene catálogo (necesita el ecosistema).
- [ ] **F12·3 [sf] La tienda muestra las fotos que se suben en el sistema**
  - Para qué: cargar cada foto una sola vez.
  - Qué hacer: `/media/[...path]` lee de `MEDIA_DIR` (montado `:ro`) con `Cache-Control` largo y `next/image` sobre esas rutas.
  - Cierra cuando: las fotos subidas en el panel se ven en el sitio.
  - Hecho así: `/media/catalog/<id>/<uuid>.webp` y `/media/categories/<id>/<uuid>.webp` se leen de `MEDIA_DIR` (el volumen `media`, montado `:ro`, que [infra] ya pasaba) con `Cache-Control: public, max-age=31536000, immutable`; la ruta se valida con una regla pura (`src/domain/media.ts`: tres segmentos, carpeta conocida, solo `.webp`) y `realpath` impide salir del volumen. Las rutas de dos segmentos siguen sirviendo las fotos propias del sitio hasta que se borre su panel (F12·5). `next/image` las optimiza sin configuración extra. Probado en el ecosistema: una foto subida al Army desde la API del panel se sirvió en el sitio en el momento y dio 404 al borrarla; la ficha de la Trapecio muestra sus fotos, sin errores en la consola.
- [ ] **F12·4 [sf] Un link viejo a un producto sigue funcionando después de cambiarle el nombre**
  - Para qué: no perder visitas ni posicionamiento en Google.
  - Qué hacer: un slug que figura en `slug_redirects` responde 308 al nuevo.
  - Cierra cuando: cambiar el slug en el panel no rompe el link viejo.
  - Hecho así: en `proxy.ts` y no en la página, porque la ficha se transmite en streaming y ahí la redirección saldría con estado 200. El proxy lee `slug_redirects` entera con un pool de una conexión y la guarda un minuto (`src/server/catalog/slug-redirects.ts`; si la base no responde, la ficha sigue andando y el slug viejo da 404); la regla es pura (`productRedirectPath`). Para eso el pool del lector pasó a `src/server/catalog/pool.ts`, sin `server-only`, como el worker. Probado en el ecosistema: cambiar el slug del Army desde la API del panel hizo que el viejo respondiera 308 al nuevo, conservando la consulta (`?utm_source=…`); después se volvió al slug original. El contrato decía 301: queda 308, que también es permanente.
- [ ] **F12·5 [sf] El sitio deja de tener catálogo y panel propios**
  - Para qué: que no haya dos lugares donde editar un producto.
  - Qué hacer:
    - Borrar las rutas `/admin`, `server/actions/admin/*`, `server/admin/*`, `server/auth/session.ts` y los modelos `AdminUser`/`AdminSession`.
    - Borrar los modelos de catálogo y `StoreSettings`, el seed de catálogo y `scripts/import-woocommerce.ts`.
    - Hacerlo con una migración Prisma que borra las tablas, **sin reset**.
    - Redirigir `/admin/*` y `/wp-admin` a la home.
    - Actualizar el README y el `CLAUDE.md` del repo.
  - Cierra cuando: `grep -r "requireAdmin\|AdminUser" src` no devuelve nada, y typecheck, lint y tests están en verde.
  - Hecho así: borrados el panel (`/admin`, sus acciones, `server/admin`, `server/auth`, `components/admin`), el seed y los modelos de catálogo, `StoreSettings`, `AdminUser` y `AdminSession`, con una migración que borra sus tablas (generada con `prisma migrate diff`, sin reset; en el ecosistema quedan pedidos, pagos, cotizaciones e integración). `/admin`, `/admin/*`, `/wp-admin/*` y `/wp-login.php` redirigen a la home. El worker ya no limpia sesiones; `/media/` sirve solo las fotos del sistema; los pedidos marcan cuándo comprometen stock pero no lo descuentan (lo hace tienda3d en F14·3); los mails al taller salen sin link al panel hasta F14 y F15. En [infra], el migrate del sitio ya no recibe el admin. README y `CLAUDE.md` (del repo y de la carpeta madre) actualizados. **Se apartó del plan en una cosa:** `prisma/seed/` (la foto del catálogo de WooCommerce: `catalog.json`, `media/`, `schema.ts`) y `scripts/import-woocommerce.ts` no se borraron, porque F9·3 y F20·1 vuelven a correr la importación de F9, que los lee; el sitio ya no los carga y se borran después del lanzamiento. Verificación de la fase: las e2e de [sf] (tienda, filtro por categoría, compra con pago simulado y cotización; escritorio y celular) pasan contra el ecosistema (`E2E_BASE_URL=http://tienda.localhost`), con el precio del sistema.
- [ ] **F12·6 [sf] El carrito usa los precios y la disponibilidad del sistema**
  - Para qué: que el cliente nunca pague un precio viejo ni compre algo oculto.
  - Qué hacer: las líneas guardan ids de `storefront_v1.variants`, y precio, disponibilidad y máximo salen de la vista (D3: precio de cantidad 1).
  - Cierra cuando: ocultar un producto en el panel lo saca del carrito con aviso ("ya no está disponible").
  - Hecho así: el carrito sigue siendo una cookie con ids de variante, ahora de `storefront_v1.variants`. `getCartDetails`, agregar y cambiar cantidades leen sin caché la vista (`readSaleRows`), y una regla pura (`cartFromRows`) arma las líneas: lo que la vista ya no muestra se saca con aviso, lo agotado también, y lo que pasa el tope se recorta. Sin JavaScript, la variante sale de las claves de cada opción (`findVariantByOptions`). `order_items.variantId` queda como texto, sin clave foránea a las variantes del sitio (migración que solo borra la restricción, sin reset). Hasta F14·3 el stock no se descuenta: el del sitio ya no aplica y el del sistema llega con los pedidos. Probado en el ecosistema con Playwright: la Trapecio 280 Marrón entra al carrito a $ 39.450 ("Se fabrica a pedido"), la compra con pago simulado crea el pedido con el id y el SKU de la variante del sistema, y ocultarla desde el panel la saca del carrito con el aviso.

**Verificación:** verificación mínima de [sf], y e2e de catálogo y carrito adaptadas al ecosistema. Además, cambiar un ajuste en `/tienda-online/ajustes` cambia lo que muestra el checkout (criterio que viene de F8·6), y la lectura del catálogo se implementa leyendo solo `docs/contrato-storefront-v1.md` (criterio que viene de F10·4).
Publicar las 13 publicaciones migradas y comparar contra el sitio de hoy.

---

### F13 — Cuentas de cliente · 20–30 h

> **Objetivo:** que para comprar haya que tener una cuenta, y que la cuenta guarde todas las compras (T6).

- [ ] **F13·1 [sf] El sitio guarda cuentas de cliente**
  - Para qué: tener la base para comprar con cuenta y ver el historial.
  - Qué hacer:
    - `Customer`: `id` uuid, `email` único normalizado, `passwordHash` (scrypt de `server/auth/password.ts`), nombre, apellido, teléfono, documento opcional, `emailVerifiedAt`, `failedLoginAttempts`, `lockedUntil`, `acceptedTermsAt`, `createdAt` y `lastLoginAt`.
    - `CustomerSession` (hash del token, vencimiento, último uso).
    - `CustomerEmailToken` (`VERIFY`/`RESET`, hash, vencimiento, `usedAt`).
    - `CustomerAddress`.
  - Cierra cuando: la migración aplica y hay tests del dominio de tokens.
  - Hecho así: modelos `Customer` (id uuid, email único normalizado, scrypt, datos, verificación, intentos y bloqueo, aceptación de términos, último ingreso), `CustomerSession` (hash del token, vencimiento, último uso), `CustomerEmailToken` (`VERIFY`/`RESET`) y `CustomerAddress` (los campos del envío de un pedido), más `Order.customerId` (null en los pedidos anteriores). `src/server/auth/password.ts` volvió del historial: F12·5 lo había borrado con el login del panel. Las reglas están en `src/domain/accounts.ts`: normalizar el email, hash de tokens, largo de la contraseña, estado de un link de un uso, sesión de 30 días renovada por uso como mucho una vez por día, y bloqueo de 15 minutos al octavo intento fallido. La migración se generó con `prisma migrate diff`, se aplicó en el ecosistema sin diferencias con el esquema, y tiene 7 tests.
- [ ] **F13·2 [sf] El cliente se registra y verifica su email**
  - Para qué: que cada compra tenga un email real para los avisos (D5).
  - Qué hacer:
    - `/mi-cuenta/registro` con aceptación de términos y privacidad.
    - Mail con link de un uso válido 24 h; `/mi-cuenta/verificar`.
    - Reenvío limitado a 3 por hora.
    - El registro no revela si el email ya existe ("Si el email no estaba registrado, te mandamos un link").
  - Cierra cuando: e2e de registro → mail en Mailpit → verificación.
  - Hecho así: `src/server/accounts/service.ts` crea la cuenta (scrypt, aceptación de términos con fecha) y manda el link de verificación (`/mi-cuenta/verificar/?token=…`, 24 h, un uso, la base guarda el hash). La ruta verifica y redirige a `/mi-cuenta/email-confirmado/` con el resultado (confirmado, ya usado, vencido o inválido; en los dos últimos se pide otro link). Hasta 3 links por hora por cuenta, más un límite por IP. La pantalla dice siempre "Si el email no estaba registrado, te mandamos un link": si el email ya tenía cuenta, su dueño recibe otro link (si no la verificó) o un mail con cómo ingresar o recuperar la clave. Se quitó la redirección heredada de `/mi-cuenta/*`. e2e en el ecosistema (escritorio y celular), leyendo los mails de Mailpit por su API: registro → mail → confirmación, el mismo link otra vez da "ya se usó", un segundo registro con el mismo email llega como "Ya tenés una cuenta", y los datos inválidos no crean nada.
- [ ] **F13·3 [sf] El cliente ingresa a su cuenta de forma segura**
  - Para qué: proteger las cuentas de intentos de adivinar contraseñas.
  - Qué hacer:
    - `/mi-cuenta/ingresar`.
    - Cookie `tp_session`: `httpOnly`, `Secure` en producción, `SameSite=Lax`, 30 días con renovación por uso, token rotado al ingresar.
    - Bloqueo de 15 min tras 8 intentos fallidos (como tienda3d), más límite por IP y por email (`server/rate-limit.ts`).
    - Mensajes genéricos y `/mi-cuenta/salir`.
  - Cierra cuando: hay tests de bloqueo, rotación y vencimiento.
  - Hecho así: `src/server/accounts/session.ts` abre la sesión (token aleatorio en la cookie, hash en la base; al ingresar se borra la sesión anterior del navegador) y `getCustomer` la valida y la extiende como mucho una vez por día. La cookie `tp_session` es `httpOnly`, `SameSite=Lax`, `Secure` cuando `SITE_URL` es https, y dura lo máximo del navegador: el vencimiento real (30 días desde el último uso) está en la base. `authenticate` aplica el bloqueo de la base (8 intentos, 15 minutos) y límites en memoria por IP y por email, que bloquean igual a un email sin cuenta, y compara contra un hash de mentira si la cuenta no existe. Mensajes genéricos; `volver` solo acepta rutas del sitio (`safeReturnPath`); `/mi-cuenta/salir` solo por POST. `/mi-cuenta` muestra el saludo y, sin email verificado, el reenvío del link (se completa en F13·5). Tests: vencimiento y bloqueo en el dominio; e2e en el ecosistema (escritorio y celular) de rotación (el token viejo deja de valer), salida, bloqueo al octavo intento (después ni la clave correcta entra) y mensaje igual para un email sin cuenta. `pnpm typecheck` corre `next typegen` antes: el contenedor de desarrollo reescribe `next-env.d.ts`.
- [ ] **F13·4 [sf] El cliente recupera su contraseña por email**
  - Para qué: no perder clientes que se olvidaron la clave.
  - Qué hacer: `/mi-cuenta/olvide-mi-clave` → link de 1 h → `/mi-cuenta/restablecer`, que cierra todas las sesiones.
  - Cierra cuando: un link usado o vencido no funciona (test).
  - Hecho así: `requestPasswordReset` manda el link (`/mi-cuenta/restablecer/?token=…`, 1 h, hasta 3 por hora y por cuenta, más un límite por IP); la pantalla responde lo mismo exista o no la cuenta. La página valida el link sin usarlo (`no-referrer`, para que el token no viaje) y muestra el formulario o el motivo (usado, vencido, inválido) con "Pedir otro link". `resetPassword`, en una transacción: marca el link usado, cambia la clave, desbloquea la cuenta, da el email por verificado, anula los otros links de restablecer y borra todas las sesiones; después lleva al ingreso con "Guardamos tu contraseña nueva". Tests: el vencimiento en el dominio (`emailTokenState`); e2e en el ecosistema (escritorio y celular): mail en Mailpit → clave nueva → la sesión abierta en otro navegador se cierra, la clave vieja no entra y la nueva sí, y el link ya usado muestra "Ese link ya se usó".
- [ ] **F13·5 [sf] El cliente ve sus compras y sus datos en Mi cuenta**
  - Para qué: consultar cómo va cada compra sin escribirle a la tienda.
  - Qué hacer:
    - `/mi-cuenta` (resumen), `/mi-cuenta/compras` (lista), `/mi-cuenta/compras/[numero]` (detalle con estados, seguimiento e historial), `/mi-cuenta/datos`, `/mi-cuenta/direcciones` y cambio de contraseña (cierra las otras sesiones).
    - Quitar la redirección heredada `/mi-cuenta/* → /tienda/` de `next.config.ts`: se reusa la URL que tenía WordPress.
    - Proteger `/mi-cuenta/*` en `src/proxy.ts`.
  - Cierra cuando: un cliente ve solo sus compras; pedir la de otro devuelve 404.
  - Hecho así: `/mi-cuenta` (saludo, aviso si falta confirmar el email, últimas 3 compras y salir), `/mi-cuenta/compras` y `/mi-cuenta/compras/[numero]` (el resumen del pedido, que ahora es un componente compartido con `/pedido/[id]`, más el historial de estados con fecha y hora de Argentina, el seguimiento y el link a la página del pedido para pagar), `/mi-cuenta/datos` (nombre, teléfono, documento y cambio de contraseña con la actual, que cierra las otras sesiones) y `/mi-cuenta/direcciones` (agregar, principal, borrar; hasta 10). Las compras se buscan siempre con el id del cliente (`src/server/accounts/orders.ts`), así que la de otro da el mismo 404 que una inexistente. El proxy protege `/mi-cuenta/*` salvo ingresar, registrarse, verificar y las claves (regla pura `needsAccount`), y cada página y acción vuelve a validar la sesión. Las reglas de teléfono, documento, provincia y código postal salen de `src/domain/checkout.ts` para el checkout y la cuenta. Acceso a Mi cuenta en el encabezado. e2e en el ecosistema: Ana compra y ve la compra con su historial; Beto pide ese número y ve el 404, y no ve compras; la dirección del envío queda como principal; datos, contraseña (la actual equivocada no pasa; la otra sesión se cierra) y direcciones; sin sesión, Mi cuenta lleva al ingreso. La suite completa (26) pasa.
- [ ] **F13·6 [sf] Para comprar hay que tener cuenta**
  - Para qué: que cada compra quede en el historial de un cliente identificado.
  - Qué hacer:
    - Sin sesión, `/finalizar-compra` lleva a `/mi-cuenta/ingresar?volver=/finalizar-compra` (con link a registro). El carrito sigue en la cookie.
    - Con sesión pero sin email verificado, pide verificar.
    - Prellenar con los datos y las direcciones.
  - Cierra cuando: e2e muestra que sin cuenta no se puede comprar y que el carrito sobrevive al ingreso.
  - Hecho así: tres controles. El proxy manda al ingreso (`?volver=/finalizar-compra/`) a quien llega sin cookie de sesión; la página valida la sesión, pide confirmar el email si falta (con el reenvío del link) y prellena con los datos de la cuenta y la dirección guardada (`src/server/accounts/profile.ts`); la acción vuelve a exigir cuenta verificada, usa el email de la cuenta (el campo queda de solo lectura) y guarda `Order.customerId`. La primera dirección de envío queda guardada como principal. e2e en el ecosistema: carrito anónimo → "Finalizar compra" lleva al ingreso → cuenta nueva verificada por Mailpit → al ingresar vuelve al checkout con el carrito y los datos → compra con pago simulado; y una cuenta sin confirmar ve el pedido de confirmación. Ajustes de la e2e: espera de 30 s (en desarrollo cada ruta se compila la primera vez), pasos comunes en `tests/e2e/account-helpers.ts`, y campos del checkout por id porque Next 16 deja montada y oculta la página anterior. Los límites por IP subieron a 30 registros por hora y 60 ingresos cada 15 minutos (detrás de un NAT hay muchas personas por IP); el bloqueo por cuenta sigue en 8 intentos.
- [ ] **F13·7 [sf] El sitio cumple con la ley de datos personales**
  - Para qué: informar cómo se usan los datos y permitir pedir la baja.
  - Qué hacer: página de política de privacidad (texto a acordar con la dueña), consentimiento registrado y "Pedir la baja de mi cuenta" (en v1, por mail a la tienda).
  - Cierra cuando: la página está publicada y enlazada en el registro y en el footer.
  - Hecho así: `/politica-de-privacidad` con un **borrador** según la ley 25.326 (responsable y contacto, qué datos se guardan, para qué, cuánto tiempo, derechos de acceso, rectificación y supresión, seguridad, cookies solo necesarias y la leyenda obligatoria de la AAIP); el contenido está en `src/content/pages.ts` (`PRIVACY`) y **lo tiene que aprobar la dueña antes del lanzamiento**. Enlazada en el registro, en el pie y en el sitemap. El consentimiento queda registrado en `Customer.acceptedTermsAt` (F13·2). "Pedir la baja de mi cuenta" está en Mis datos: un mail a la tienda desde el email de la cuenta. La e2e de páginas principales suma la política.
- [ ] **F13·8 [sf][t3d] Cada cliente de la web aparece en Clientes del sistema**
  - Para qué: que el taller vea quién compra, con su historial (D4).
  - Qué hacer:
    - [sf] `customer.upserted` por outbox al registrarse y al cambiar datos (solo nombre, email, teléfono y documento).
    - [t3d] `POST /customers` de la API de integración: crea o actualiza un `Customer` tipo `STANDARD` con `source = WEB` y `externalId`; si el email ya es de un cliente existente, lo vincula (D4).
    - [t3d] Filtro por origen en `/clientes`.
  - Cierra cuando: un cliente que se registra en el sitio aparece en Clientes del sistema con origen web, y uno cuyo email ya existía queda vinculado al cliente existente (test).
  - Hecho así: en [t3d], `Customer` suma `source` (`SYSTEM`/`WEB`) y `externalId` (el id de la cuenta del sitio, único), y la API de integración, `POST /customers` (alcance `customers:write`, `Idempotency-Key` obligatoria, con `once()` de F11·4). Si el `externalId` ya existe, actualiza: un cliente web sigue los datos de la cuenta, y uno del sistema vinculado solo completa lo que le falta. Si el email (sin distinguir mayúsculas) es de un cliente existente, lo vincula sin cambiar su tipo ni su nombre (D4). Si no, crea un `STANDARD` de origen web. En `/clientes`, filtro por origen (Todo, Web, Sistema) y marca "Web". En [sf], `customer.upserted` sale por el outbox en la transacción del cambio, con solo los datos de contacto. **Se apartó del plan en una cosa:** sale al confirmar el email (también si se confirma con una clave nueva) y no al registrarse, para que Clientes no se llene de cuentas sin verificar; después, en cada cambio de datos de una cuenta verificada. Tests en [t3d] por HTTP: alta y repetición con la misma clave (un solo cliente), actualización, vínculo con un mayorista con el email en mayúsculas (sigue mayorista y con su nombre), y rechazos (sin clave de idempotencia, datos inválidos, sin alcance). En el ecosistema: una cuenta nueva aparece como "Ana Prueba", estándar y web, y la de un email de un mayorista queda vinculada a él; los dos avisos se entregaron al primer intento.

**Verificación:** verificación mínima de [sf] y e2e de cuentas.

---

### F14 — Pedidos de punta a punta · 30–45 h

> **Objetivo:** que el sitio guarde cada compra, el sistema la registre y el admin la gestione, y que
> el cliente vea cada cambio (T4).

- [ ] **F14·1 [sf] Cada compra guarda qué se pagó y en qué etapa de preparación está**
  - Para qué: separar el pago de la preparación, cada uno con su responsable.
  - Qué hacer:
    - Migración de `Order`: `customerId` obligatorio, `paymentStatus` + `fulfillmentStatus` (§5.6) en lugar de `status`, y `systemCode`.
    - `OrderItem` con snapshot: `webVariantId`, `sku`, `systemProductId`, nombre, etiqueta de la variante, colores elegidos `{línea: {id, nombre, hex}}`, atributos y precio unitario.
    - Portar `domain/orders.ts` a los dos ejes.
  - Cierra cuando: hay tests de dominio de las transiciones de cada eje.
  - Hecho así: `Order` cambia `status` por `paymentStatus` (`PENDING`, `AWAITING_TRANSFER`, `APPROVED`, `REJECTED`, `REFUNDED`) y `fulfillmentStatus` (`RECEIVED`, `PREPARING`, `READY_FOR_PICKUP`, `SHIPPED`, `DELIVERED`, `CANCELLED`), y suma `systemCode` (único). La migración convierte los pedidos existentes de un modelo al otro (la transferencia pendiente pasa a `AWAITING_TRANSFER`) y saca `stockAppliedAt`, porque el stock lo reserva tienda3d (F14·3). Las líneas guardan `webVariantId` y `selections` (lo elegido, con etiqueta, valor, clave y color). `domain/orders.ts`: pago inicial según el medio, `orderPaymentFor` (idempotente), transiciones de preparación portadas del panel viejo (según la entrega, y preparar exige el pago aprobado) y `orderLabel`, la etiqueta combinada que ve el cliente. El servicio suma `confirmTransfer` y `changeFulfillment`, que van a usar los avisos de tienda3d (F14·6). **Se apartó del plan en dos cosas:** `customerId` sigue nulo en la base (lo exige la app), por los pedidos de prueba anteriores a las cuentas; y la línea no guarda `systemProductId`, porque el contrato no lo expone: lo resuelve tienda3d con `webVariantId` (F14·3). Tests de los dos ejes y de la etiqueta; e2e 26/26.
- [ ] **F14·2 [t3d] El sistema registra los pedidos de la web con un código propio**
  - Para qué: gestionar los pedidos web junto al resto del trabajo del taller.
  - Qué hacer:
    - En `Customer`: campos `source` (`SYSTEM` | `WEB`) y `externalId` (único, opcional) para los clientes de la web (D4).
    - `WebOrder` (vinculado a `Customer`), `WebOrderItem` (con `webVariantId`, `productId`, `colorSelections` y `productionOrderId?`) y `WebOrderEvent`.
    - Código `W-AAAA-NNNN` con `DocumentCodeService` (scope `WEB_ORDER:W`), usando el año de Argentina.
  - Cierra cuando: la migración aplica y hay un test del código correlativo.
  - Hecho así: `source`/`externalId` de `Customer` ya estaban (F13·8). Modelos `WebOrder` (código único, `externalId` = id del pedido en el sitio para la idempotencia de F14·3, número visible, cliente, `paymentStatus` y `fulfillmentStatus` con los estados de §5.6, entrega y dirección, montos en centavos como el sitio, seguimiento, notas internas, motivo de cancelación, fecha del pedido y del pago), `WebOrderItem` (variante web, producto del sistema, SKU, nombre, etiqueta, lo elegido en `selections`, precio, `reservedQuantity` para devolver el stock al cancelar y `productionOrderId`) y `WebOrderEvent` (historial con el usuario del panel o nulo si vino del sitio). `WebOrdersService.nextCode` usa `DocumentCodeService` con el scope `WEB_ORDER:W:<año>` y el año de Argentina (`yearInArgentina`: el 31/12 a las 23:30 de acá ya es 2027 en UTC). Tests: correlativo, ocho pedidos simultáneos sin repetir y el cambio de año; la migración aplica en el ecosistema.
- [ ] **F14·3 [t3d][sf] Un pedido se confirma solo si el sistema valida precio y stock**
  - Para qué: no vender a un precio viejo ni más unidades de las que hay (D2).
  - Qué hacer:
    - [t3d] `POST /orders` es idempotente por `externalId`:
      - valida cada línea contra `web_prices` (si un precio cambió, 409 con los precios nuevos) y la disponibilidad;
      - reserva stock de las variantes con stock (`updateMany` con guarda `stockQuantity >= qty`), todo en una transacción;
      - devuelve el código.
    - [sf] El checkout crea el pedido en estado borrador, llama al sistema y lo confirma con el código. Si el sistema falla o rechaza, no hay pedido: se le explica al cliente y el carrito queda igual.
  - Cierra cuando:
    - repetir la llamada no duplica;
    - dos compras simultáneas de la última unidad dejan una sola aprobada (test de concurrencia);
    - un cambio de precio en medio del checkout muestra el precio nuevo.
  - Hecho así: [t3d] `POST /orders` (alcance `orders:write`): en una transacción lee las líneas de `storefront_v1.variants` (la misma vista que el sitio; el rol de la API ahora la puede leer, `grants.sql`), rechaza con 422 lo que ya no está a la venta y con 409 un precio distinto (devuelve los precios nuevos) o el stock que no alcanza (bloquea las filas de las variantes con `FOR UPDATE`, en orden), reserva el stock ("stock y después a pedido" reserva lo que hay), crea o vincula al cliente (F13·8), toma el código y crea `WebOrder` con su historial; el cambio de stock avisa `catalog.changed`. Idempotente por `externalId`; dos llamadas simultáneas del mismo pedido ven el mismo código. [sf] El checkout crea el pedido como borrador, lo registra (reintenta ante un corte de red, porque es idempotente) y guarda `systemCode`; si el sistema lo rechaza o no responde, borra el borrador y explica el motivo con el nombre del producto (`systemRejectionMessage`), y el carrito queda igual. El formulario manda el subtotal que vio el cliente: si cambió, se muestra el nuevo antes de cobrar. [infra] El sitio recibe la clave de API (`STOREFRONT_API_KEY_FILE`). Tests: en [t3d] por HTTP, registro con reserva, repetición sin duplicar, precio cambiado (409 con el precio nuevo y nada reservado), **dos compras simultáneas de la última unidad (una 201 y una 409, stock 0)** y lo oculto (422). En el ecosistema, la e2e completa (26) registra cada compra como `W-2026-000N`, y con el precio cambiado en el medio del checkout aparece "el subtotal ahora es $ 41.000,00". Queda abierto: si el sistema registró el pedido pero la respuesta se perdió tres veces, el sitio borra su borrador y en tienda3d queda un pedido sin pago, que el admin cancela (F14·5). El pago aprobado todavía no llega a tienda3d: va con los avisos de F14·6.
- [ ] **F14·4 [sf] El cliente paga por transferencia**
  - Para qué: poder vender antes de conectar Mercado Pago (D7).
  - Qué hacer: la transferencia muestra las instrucciones de los ajustes y deja el pedido en `AWAITING_TRANSFER`. El pago simulado solo existe en local (ya validado en `env.ts`).
  - Cierra cuando: e2e completa con transferencia en el ecosistema.
  - Hecho así: el checkout ya cubría la transferencia desde F14·1/F14·3: se ofrece solo con `bankTransferEnabled` en los ajustes, el pedido nace en `AWAITING_TRANSFER`, la página del pedido muestra las instrucciones de los ajustes y "Esperando tu transferencia", y sale el mail con los datos para transferir. El pago simulado lo rechaza `env.ts` fuera de local. Lo nuevo es la e2e `tests/e2e/orders.spec.ts` [sf], que en el ecosistema registra un cliente, compra la Trapecio Marrón 280 con retiro y transferencia, y comprueba el pedido, el alias de los ajustes, el mail al cliente, el aviso a la tienda y la compra en Mi cuenta (escritorio y móvil). Requiere en local la transferencia habilitada en _Tienda online → Ajustes_, con instrucciones (`Alias: TIENDA.PLASTIK.PRUEBA`) y email de avisos (`tienda.local@example.com`).
- [ ] **F14·5 [t3d] El admin gestiona los pedidos web desde el sistema**
  - Para qué: confirmar pagos, preparar, enviar y cancelar desde un solo lugar.
  - Qué hacer:
    - `/tienda-online/pedidos`: lista con filtros (estado, pago, fecha, entrega) y contador de nuevos en el menú.
    - `/tienda-online/pedidos/[id]`: cliente, entrega, ítems con colores (swatches) y atributos, pago, historial y notas internas.
    - Acciones: confirmar transferencia, preparar, listo para retirar, enviado (con seguimiento), entregado y cancelar (pide motivo y libera stock).
  - Cierra cuando: cada acción respeta §5.6 (tests de API) y queda en auditoría.
  - Hecho así: [api] `WebOrdersController` (`/web-orders`, todo con `ecommerce:orders`, también la lectura, porque tiene datos del cliente): lista con filtros por preparación, pago, entrega, días de Argentina y "para atender"; detalle con ítems, lo elegido, cliente, entrega, pago, historial con quién lo hizo y `actions` (lo que el admin puede hacer ahora); `confirm-transfer`, `fulfillment` (preparar, listo, enviado con seguimiento, entregado), `cancel` (motivo obligatorio) y `notes`. Las reglas están en `web-orders/domain/order-flow.ts` (portadas del panel viejo: preparar exige el pago aprobado, la entrega define listo o enviado, lo enviado ya no se cancela). Cada cambio pasa solo si el pedido sigue como se leyó (dos admins a la vez: uno gana, el otro recibe 409), suma un evento al historial y queda en auditoría. Cancelar devuelve al stock lo reservado (`reservedQuantity` a 0) y avisa `catalog.changed`. "Para atender" = recibido con la transferencia por confirmar o ya pagado: es el contador junto a **Pedidos web** en el menú. Los enums de `shared` se comparan con Prisma al compilar (`web-orders.contract.ts`). [web] `/tienda-online/pedidos` (lista en el servidor, filtros en la URL) y `/tienda-online/pedidos/[id]` (acciones, notas internas, colores con su muestra, enlaces al cliente, al producto y a la orden de producción). Tests: dominio (6) y API (8: contador y filtros, sin pago no se prepara, retiro y envío, seguimiento, cancelar devuelve el stock una sola vez, confirmación simultánea, notas, sin permiso 403). En el ecosistema se recorrió en el navegador: confirmar, preparar, notas y cancelar W-2026-0005. **Queda para F14·6:** el sitio todavía no se entera de estos cambios (W-2026-0005 sigue esperando la transferencia en Mi cuenta), y un pago de Mercado Pago aprobado en el sitio todavía figura pendiente acá.
- [ ] **F14·6 [t3d][sf] El cliente ve cada cambio de su pedido y recibe un mail**
  - Para qué: que no tenga que preguntar cómo va su compra.
  - Qué hacer:
    - [t3d] Emitir `order.fulfillment_changed` y `order.payment_confirmed_manually` por outbox.
    - [sf] Aplicarlos, sumarlos al historial y mandar el mail correspondiente.
  - Cierra cuando: un cambio en el panel se ve en "Mis compras" en menos de 30 s, con el mail en Mailpit.
  - Hecho así: [t3d] Confirmar la transferencia, cada paso de la preparación y cancelar escriben su aviso en el outbox, en la misma transacción: `order.payment_confirmed_manually {externalId, code, paidAt}` y `order.fulfillment_changed {externalId, code, status, trackingCode?, changedAt}` (el motivo de la cancelación no viaja: es interno). Nueva ruta `POST /orders/{externalId}/events` (alcance `orders:events`, Idempotency-Key): `payment_updated {paymentStatus, paidAt, changedAt}` refleja el pago del sitio en el pedido, con su historial y auditoría; `paymentChangedAt` (migración) hace que un aviso más viejo no pise uno nuevo, y un pedido que el sistema no tiene se confirma igual para que el sitio no lo reintente 48 h. [sf] `order.fulfillment_changed` refleja la etapa que decidió el taller (`fulfillmentChangedAt`, migración, ordena los avisos), la suma al historial y manda el mail de esa etapa; `order.payment_confirmed_manually` aprueba la transferencia (mail "Confirmamos tu pedido") y, como todo cambio del pago (`movePayment`), sale de vuelta a tienda3d por el outbox: así un pago de Mercado Pago aprobado en el sitio queda aprobado en el panel. Un aviso mal formado se registra y no se reintenta. Las transiciones de preparación del sitio se borraron: las aplica el panel (F14·5). [sf][infra] `RATE_LIMIT_SCALE` multiplica los límites por IP solo con `SITE_URL` en localhost (el sitio no arranca si se usa en otro lado); el ecosistema local usa ×10, porque la e2e completa entra desde una IP y superaba los de registro y compra. Tests: [t3d] los avisos que salen de cada acción, y la ruta (aplica una vez, repetido no duplica, uno viejo no pisa, pedido desconocido, sin Idempotency-Key 400); [sf] lectura de los avisos y el cuerpo del pago; e2e en el ecosistema con el admin de tienda3d (`E2E_SYSTEM_ADMIN_*`, ver `playwright.config.ts`): **confirmar la transferencia, preparar y listo para retirar desde el panel se ven en Mis compras en segundos con sus tres mails**, y un pago simulado aprobado llega al panel y su cancelación al cliente. E2e completa 32/32 (una corrida repetida por una recarga del modo desarrollo).
- [ ] **F14·7 [t3d] Desde un pedido se genera su orden de producción con los colores elegidos**
  - Para qué: fabricar exactamente lo que pidió el cliente sin volver a cargarlo.
  - Qué hacer: botón "Generar orden de producción" en el ítem, que precarga producto, cantidad y `filamentOverrides`, armados con las piezas de cada opción de color y el color elegido. Vincula el ítem con la orden. Requiere F2·3 y F2·5.
  - Cierra cuando: la orden generada para una Trapecio Marrón 280 tiene el color Marrón en todas sus piezas de PLA.
  - Hecho así: en el detalle del pedido, cada ítem sin orden tiene **Generar orden de producción** (con el pedido pagado y antes de salir del taller; pide `ecommerce:orders` y `production:execute`). El diálogo muestra el color de cada pieza y las unidades a fabricar (sugiere lo que no sale del stock: cantidad menos `reservedQuantity`). `productionColors` (dominio, con tests) arma los `filamentOverrides`: cada pieza del producto toma el color que el cliente eligió en la opción de color que la pinta (`web_color_option_pieces`), solo las piezas de ese producto; si una pieza con colores no la cubre ninguna opción, no se genera y el panel lo dice. La orden se crea con `ProductionsService.create` (misma validación de colores que Producción), con una nota que nombra el pedido; se vincula al ítem (si otro admin la generó a la vez, la propia se cancela y responde 409), suma un evento al historial y queda en auditoría. Tests: dominio (3) e integración (plan con el color de la pieza, la orden con el color y vinculada una sola vez, sin pago 422, sin permiso de producción 403). En el ecosistema: **OP-2026-0001, generada desde W-2026-0013 (Trapecio Marrón 280), tiene Marrón en Pantalla, Cuerpo y Cubre portalámparas.**
- [ ] **F14·8 [t3d] El admin ve los pedidos web de cada cliente**
  - Para qué: conocer a quién compra por la web y cuánto.
  - Qué hacer: pestaña **Pedidos web** en el detalle de `/clientes/[id]` y columna con la cantidad de pedidos web en el listado. El precio de esos pedidos sigue siendo el publicado (D4).
  - Cierra cuando: un cliente con dos compras las muestra a las dos.
  - Hecho así: el listado de `/clientes` suma la columna **Pedidos web** (`webOrderCount`, un `_count` en la misma consulta) y la ficha, en Histórico, la pestaña **Pedidos web** (con `ecommerce:orders`): cada pedido con código, número, fecha, pago, preparación y total, con link a su detalle, y el resumen de cuántos hay y cuánto se pagó, aclarando que es el precio publicado de la tienda (D4). La lista de pedidos web acepta `?customer=<id>`. Tests: con dos compras de Ana y una de Bea, la ficha de Ana trae las dos y el listado dice 2 y 1. Se miró en el ecosistema con un cliente de la e2e.
- [ ] **F14·9 [sf] El cliente y la tienda reciben los mails de cada pedido**
  - Para qué: avisos automáticos en cada paso de la compra.
  - Qué hacer: portar y ajustar `server/mail/templates.ts` (pedido recibido con instrucciones de transferencia, pago confirmado, cada cambio de preparación y cancelación) y el aviso de pedido nuevo a `notification_email`.
  - Cierra cuando: e2e encuentra los mails en Mailpit con el número y el código correctos.
  - Hecho así: [sf] Los mails ya estaban (pedido recibido con los datos para transferir, pago confirmado, pago rechazado, cada etapa de la preparación con la cancelación, y el aviso de pedido nuevo a `notification_email`); ahora todos llevan "Pedido #N · código W-AAAA-NNNN" (el número que ve el cliente y el código del taller), y el aviso a la tienda suma el código al asunto y el botón **Ver en el panel**, que va a `SYSTEM_PANEL_URL/tienda-online/pedidos/<código>` (nueva variable opcional; sin ella el aviso sale sin link). [t3d] El detalle del pedido se abre también por su código. [infra] `SYSTEM_PANEL_URL=http://sistema.localhost` en el sitio. Tests: plantillas (número y código en los mails al cliente, solo el número si el pedido no tiene código, asunto y link del aviso) y la ruta por código; e2e en el ecosistema: en la compra por transferencia que mueve el taller, **los cuatro mails al cliente (recibido, confirmado, en preparación, listo para retirar) y el aviso a la tienda llevan el número y el código correctos**, y el aviso trae el link al panel. Con esto queda cubierta la verificación de F14: esa e2e recorre compra → panel → confirmar → preparar → listo con los estados en Mis compras y los 4 mails, y que cancelar devuelve el stock lo prueban los tests de la API (F14·5).

**Verificación:** verificación mínima de los dos repos. E2e del ecosistema: compra → panel → confirmar
transferencia → preparar → listo → cliente ve los estados y recibe 4 mails. Cancelar libera stock.

---

### F15 — Solicitudes de personalización · 10–15 h

> **Objetivo:** que las solicitudes del formulario "Personalización" lleguen al sistema y se puedan
> convertir en una cotización a medida.

- [ ] **F15·1 [sf] El cliente pide una personalización desde su cuenta**
  - Para qué: que cada pedido de cotización quede asociado a un cliente y se pueda seguir.
  - Qué hacer:
    - `/personalizacion` pide sesión (D16): sin cuenta lleva a ingresar o registrarse y vuelve al formulario; con cuenta, precarga nombre, email y teléfono.
    - La solicitud se guarda vinculada al cliente, con su adjunto en `sf-private`, y crea un evento `quote_request.created` en el outbox.
    - El worker la entrega como multipart y, al confirmarse la entrega, borra el adjunto local.
  - Cierra cuando: sin sesión no se puede enviar; con tienda3d apagado, la solicitud llega al prenderlo.
  - Hecho así: **Se apartó del plan en una cosa:** la página `/personalizacion` sigue pública (es la landing de los trabajos a medida y la indexan los buscadores); lo que pide la cuenta es el formulario. Sin sesión, la sección #cotizar invita a ingresar o crear la cuenta y vuelve ahí (`?volver=/personalizacion/#cotizar`); con el email sin confirmar, pide confirmarlo; con cuenta, viene precargado con nombre y WhatsApp (editables) y el email de la cuenta (fijo). La acción del servidor exige la cuenta verificada y usa su email. La solicitud guarda `customerId` y `deliveredAt` (migración) y, en la misma transacción, deja `quote_request.created` en el outbox con `{ multipart: { data, file } }`: `data` es `quoteRequestSyncBody` (id, el cliente como en `customer.upserted`, la idea, cuándo se pidió). El worker manda esas llamadas como multipart con el archivo del volumen (sin salir de su carpeta) y, entregada, borra el archivo local y marca la solicitud como entregada. El adjunto vive en `sf-uploads` (cumple el papel de `sf-private` de §5.7: es lo único que queda ahí); [infra] el worker lo monta y recibe `UPLOADS_DIR`. Los mails de recibida (cliente y tienda) siguen igual. Tests: cuerpo para tienda3d, entrega multipart con el archivo y su limpieza, y que un adjunto no salga de su carpeta; e2e: sin cuenta pide ingresar y no hay formulario, con cuenta precargada y con archivo. En el ecosistema, **con `tienda3d-api` apagado la solicitud quedó pendiente (`EAI_AGAIN`) y, al prenderlo, llegó en un minuto con su archivo en el volumen privado y el cliente vinculado; el archivo local se borró.**
- [ ] **F15·2 [t3d] El sistema recibe las solicitudes con su archivo adjunto**
  - Para qué: tener en el taller la idea y el archivo del cliente.
  - Qué hacer: `WebQuoteRequest` vinculada al `Customer` del cliente (por `externalId`), con el adjunto en `t3d-private` (mismas validaciones que en `domain/quotes.ts`: extensiones y 20 MB) y deduplicación por id.
  - Cierra cuando: hay tests de duplicado y de adjunto inválido.
  - Hecho así: `WebQuoteRequest` (migración): id del sitio (`externalId`, único), cliente (creado o vinculado con `WebCustomersService.apply`, F13·8), el contacto como lo mandó, la idea, el archivo (ruta en el volumen privado, nombre, tipo y tamaño), estado (`NEW`, `IN_REVIEW`, `QUOTED`, `DISCARDED`, los de F15·4), nota del admin y cuándo la pidió. `POST /quote-requests` (alcance `quote-requests:write`) es multipart: `data` (JSON) y `attachment` opcional. Las mismas reglas que el sitio: extensiones de `domain/quotes.ts` (422 `INVALID_ATTACHMENT`) y 20 MB (el límite de subida responde 413). El archivo va a `private/quote-requests/<uuid>.<ext>` (`StorageService` admite ahora esas extensiones) y, si la solicitud no se guarda, se borra. Idempotente por `externalId`: una entrega repetida devuelve la misma y no guarda otro archivo. Queda en auditoría. Tests: guardado con el archivo y el cliente, duplicado, formato inválido, más de 20 MB, sin archivo, datos inválidos y sin alcance (403).
- [ ] **F15·3 [t3d] Una solicitud se convierte en cotización a medida**
  - Para qué: cotizar sin volver a cargar los datos del cliente.
  - Qué hacer: `/tienda-online/solicitudes` (lista, estado, nota y descarga del adjunto con `ecommerce:orders`) y el botón **"Crear cotización a medida"**, que abre `/cotizaciones/nueva-a-medida` con el nombre, el contacto y la idea precargados.
  - Cierra cuando: de una solicitud sale una cotización `R-AAAA-NNNN` vinculada a la solicitud y al cliente.
  - Hecho así: [api] módulo `web-quote-requests` (todo con `ecommerce:orders`): lista con filtro por estado, contador de nuevas, detalle, cambio de estado y nota interna (auditados) y la descarga del archivo (siempre como adjunto, con `nosniff` y sin caché). `WebQuoteRequest.quoteId` (migración) vincula la cotización: `POST /quotes` acepta `webQuoteRequestId`, valida antes de tomar el código (404 si no existe, 409 si ya tiene cotización: no se gasta un número) y en la misma transacción crea la cotización, la vincula y deja la solicitud cotizada (si otra la ganó, no se crea). [web] **Solicitudes** en el menú de Tienda online (con el contador de nuevas), `/tienda-online/solicitudes` (pestañas por estado) y su detalle: la idea, el archivo para descargar, el cliente (link a su ficha), estado y nota, y **Crear cotización a medida**, que abre `/cotizaciones/nueva-a-medida?solicitud=<id>` con el cliente, el contacto y la idea precargados (la idea también a la vista en el aviso de arriba); ya cotizada, el botón lleva a la cotización. Tests: lista, detalle, contador, descarga y sin archivo; estado y nota; **la cotización `R-AAAA-NNNN` sale vinculada a la solicitud y al cliente, una sola por solicitud**; sin permiso, 403. En el ecosistema se descargó `logo.stl` de la solicitud de la e2e y salió R-2026-0010 vinculada.
- [ ] **F15·4 [sf][t3d] El cliente ve el estado de sus solicitudes en Mi cuenta**
  - Para qué: que sepa si su pedido de personalización está en análisis o ya fue cotizado, sin preguntar.
  - Qué hacer:
    - [t3d] Emitir `quote_request.status_changed` por outbox cuando el admin cambia el estado de una solicitud (nueva, en análisis, cotizada, descartada).
    - [sf] `/mi-cuenta/solicitudes` con la lista, el estado y la fecha de cada una.
  - Cierra cuando: un cambio de estado en el panel se ve en Mi cuenta en menos de 30 s.
  - Hecho así: [t3d] Cambiar el estado en el panel (o cotizar la solicitud, que la deja cotizada) escribe `quote_request.status_changed {externalId, status, changedAt}` en el outbox, en la misma transacción; cambiar solo la nota no avisa. [sf] Los estados de la solicitud pasan a ser los del sistema (`NEW`, `IN_REVIEW`, `QUOTED`, `DISCARDED`; migración que renombra `CONTACTED` y `CLOSED`, del panel viejo, sin uso) y `statusChangedAt` ordena los avisos. El aviso actualiza la solicitud (uno más viejo no la pisa) y **Mis solicitudes** (`/mi-cuenta/solicitudes`, nueva sección de Mi cuenta) muestra cada una con la fecha, la idea, el archivo y el estado (Recibida, En análisis, Cotizada, Descartada). Tests: [t3d] los avisos de cada cambio de estado y de la cotización; [sf] lectura del aviso; e2e en el ecosistema: **el cliente pide una cotización, el taller la pasa a En análisis desde el panel y Mis solicitudes lo muestra en segundos** (escritorio y móvil). Con esto queda la verificación de F15: esa e2e va del formulario al panel y vuelve a Mi cuenta.

**Verificación:** e2e del formulario hasta el panel y de vuelta a Mi cuenta.

---

### F16 — Prueba integral local y decisión · 12–18 h

> **Objetivo:** demostrar que el ecosistema funciona completo y seguro en local, y tener los datos
> para decidir el despliegue.

- [ ] **F16·1 [infra][sf] El ecosistema completo pasa sus pruebas de punta a punta**
  - Para qué: saber que todo funciona junto antes de decidir el despliegue.
  - Qué hacer: suite Playwright en [infra] (o en [sf] con una URL configurable) contra el perfil de producción:
    - catálogo: publicar, ocultar y cambiar precio;
    - cuentas;
    - compra completa;
    - panel;
    - solicitud de personalización;
    - caídas: tienda3d apagado durante el checkout (mensaje claro) y storefront apagado durante un cambio de estado (llega al volver).
  - Cierra cuando: la suite está en verde dos veces seguidas desde un ecosistema limpio.
  - Hecho así: la suite es la e2e del sitio (`tienda-plastik-page/storefront/tests/e2e`) con URLs configurables; [infra] `make e2e` (`scripts/e2e.sh`) la corre contra el ecosistema levantado con el admin de tienda3d y la carpeta de infra, y `compose.e2e.yaml` relaja los límites por IP mientras corre. Cubre navegación, cuentas, compra completa (Mercado Pago simulado y transferencia) con su paso por el panel y los mails, Mi cuenta, solicitudes de personalización ida y vuelta, y lo nuevo de [sf] `ecosystem.spec.ts`: **catálogo desde el panel** (ocultar y volver a publicar se ve en la tienda en segundos; un precio de insumo nuevo cambia el precio web y vuelve al de antes) y **caídas** (con `tienda3d-api` apagado el checkout dice "No pudimos confirmar tu compra en este momento" y el carrito sigue; con `storefront` apagado, la transferencia confirmada en el panel le llega al cliente al volver, por los reintentos del outbox). "Limpio": a pedido de Pablo, sobre el ecosistema local restaurado del backup de F16·3 (no una base vacía: la suite usa el catálogo real). **Perfil de producción: dos corridas seguidas, 44/44 y 44/44** (5,5 y 5,8 min). Observación: un producto oculto o inexistente responde 200 con "No encontramos esta página" y `noindex` (Next ya empezó a transmitir la respuesta cuando decide que no existe); la prueba mira el contenido.
- [ ] **F16·2 [infra] El ecosistema pasa una revisión de seguridad**
  - Para qué: no exponer datos ni rutas internas al publicarlo.
  - Qué hacer:
    - Tests de contrato del lector (F10·3).
    - `docker inspect` sin secretos y solo Caddy con puertos publicados.
    - `/api/internal/*` y `/api/integrations/*` inaccesibles desde afuera.
    - Cabeceras.
    - **OWASP ZAP baseline** (gratuito) contra `tienda.localhost` y `sistema.localhost`.
    - gitleaks en los tres repos.
  - Cierra cuando: ZAP no tiene alertas _High_ y las _Medium_ están resueltas o justificadas.
  - Hecho así: con el perfil de producción (`make up`, mismas bases y volúmenes). [infra] `scripts/verificar/seguridad.sh` (solo Caddy publica puertos; `/api/internal/*` y `/api/integrations/*` dan 404 desde los dos sitios; cabeceras; y `secretos.sh`, que ahora acepta `ADMIN_PASSWORD` para una base que no es la del seed) y `scripts/verificar/zap.sh` (OWASP ZAP baseline en Docker contra los dos sitios; reportes en `reportes/`, fuera del repo). gitleaks sobre la historia completa de los tres repos: sin hallazgos. El contrato del lector (F10·3) corre en `pnpm verify`. ZAP dio **0 High**; las Medium: faltaba la CSP en los dos sitios y la protección contra iframes en el panel → [sf][t3d] cada app manda su CSP desde `next.config` (todo del propio sitio; `frame-ancestors 'none'` y `X-Frame-Options: DENY` en el panel; `form-action` del sitio admite Mercado Pago; en desarrollo suma eval y websocket) y `Cross-Origin-Opener-Policy`; un recorrido por las páginas principales no muestra bloqueos. Quedan **justificadas**: `'unsafe-inline'` en la CSP (Next.js inyecta scripts y estilos; un nonce vuelve dinámicas todas las páginas; no hay scripts de terceros y el único HTML crudo es el JSON-LD, escapado) y "sin token anti-CSRF" (las Server Actions comparan `Origin` con el host: probado, la misma acción responde 200 desde el sitio y se aborta desde otro origen; cookies `SameSite=Lax`). Todo queda en `tienda-plastik-infra/docs/seguridad.md`.
- [ ] **F16·3 [infra] Se probó recuperar todo desde un backup**
  - Para qué: saber que funciona y cuánto tarda antes de necesitarlo.
  - Qué hacer: backup → borrar volúmenes → restaurar (F3·7). Medir el tiempo.
  - Cierra cuando: la restauración funciona y el tiempo queda en la bitácora.
  - Hecho así: sobre el ecosistema local con sus datos (la copia de :5432 y los de prueba), en el perfil de producción: `make backup` (21 s; bases de 276 y 204 KB, archivos de 7,6 y 5,8 MB), una segunda copia del backup y la comprobación de que se lee (`pg_restore --list` y `tar tzf`), y recién ahí `docker compose down -v`, `make up` vacío y `make restore`. **Total desde cero hasta atender: 2 min 46 s** (borrar 23 s, levantar vacío 99 s, restaurar 40 s, atender 4 s). Quedaron las mismas filas en las dos bases y los mismos archivos en los volúmenes; el panel deja ingresar y la tienda muestra los productos. `restore.sh` apaga ahora también el worker del sitio, que escribe en la base. Procedimiento y bitácora en `tienda-plastik-infra/docs/restauracion.md`.
- [ ] **F16·4 [infra] Sabemos cuántos recursos consume el ecosistema**
  - Para qué: elegir el tamaño y el costo del servidor.
  - Qué hacer: `docker stats` en reposo y con una carga simple (k6 o autocannon: 20 usuarios navegando y 2 compras por minuto durante 10 min).
  - Cierra cuando: hay RAM y CPU pico por servicio, con una recomendación de tamaño de EC2 y arquitectura (D11).
  - Hecho así: con el perfil de producción en esta Mac (x86_64): `docker stats` cada 5 s en reposo y durante 10 minutos con 20 personas navegando (k6) y 2 compras por minuto (Playwright, una cuenta verificada; para eso el sitio corrió con `RATE_LIMIT_SCALE=10`). Sin errores: 3461 pedidos (mediana 33 ms, p95 135 ms) y 21 compras completas. **Reposo ~460 MiB; pico conjunto 670 MiB y 2,1 núcleos.** El que trabaja es el sitio (RAM 210/243 MiB, CPU prom 0,3 núcleos, p95 0,7, picos breves de casi 2); worker 127 MiB; API 66/101 MiB; panel 67 MiB; Postgres 67/73 MiB; Caddy 41 MiB. Recomendación (a confirmar en F16·5): **`t4g.small` (Graviton ARM, 2 vCPU, 2 GiB, modo unlimited)**, o `t4g.medium` si se quiere margen; las imágenes se construyen afuera y se suben a un registro. Para D11, ARM: ~20 % más barato y `sharp`/`argon2` tienen arm64, pero hay que construir para `linux/arm64` y correr la e2e en esa arquitectura antes de pasar. Detalle y scripts en `tienda-plastik-infra/docs/recursos.md` y `scripts/carga/`.
- [ ] **F16·5 [t3d] Está decidido si se despliega y por qué**
  - Para qué: cerrar la etapa local con una decisión informada.
  - Qué hacer: checklist con las e2e en verde, seguridad, restauración, la estimación de costo mensual con los tamaños medidos y los pendientes conocidos.
  - Cierra cuando: la decisión ("sí" / "todavía no" y por qué) está en la bitácora.
- [ ] **F16·6 [infra][sf] Los dueños prueban la tienda desde su computadora**
  - Para qué: que los dueños recorran la tienda, el panel y los mails de prueba sin estar en esta Mac, mientras no hay despliegue (D23).
  - Qué hacer:
    - [infra] `make tunel`: un túnel rápido de Cloudflare (`*.trycloudflare.com`, sin cuenta ni DNS) para la tienda, el panel y el correo de prueba, cada uno detrás de usuario y contraseña en Caddy. La URL cambia cada vez que se levanta: el script la lee y se la pasa a la tienda. `make tunel-baja` vuelve a lo local.
    - [infra] La contraseña es un archivo de secretos que genera `make secretos`; nunca va al repo ni se imprime.
    - [sf] `DEMO_PUBLICA`: un modo explícito que permite el pago simulado y las claves de prueba del captcha fuera de localhost, solo en una dirección `*.trycloudflare.com`. Un dominio propio no puede usarlo.
  - Cierra cuando: por el túnel, sin contraseña responde 401, y con contraseña un e2e se registra, confirma el email en el correo de prueba y compra con el pago simulado; un test prueba que el modo demo se niega en otro dominio.
  - Hecho así: [infra] `compose.tunel.yaml`, `Caddyfile.tunel` y `scripts/tunel.sh`: tres contenedores de `cloudflared` (la misma imagen que Plan Tu Vieji), uno por puerta, y Caddy con una puerta interna por túnel (`:8081` a `:8083`), con `basic_auth`, que no se publica en la Mac. Las URLs salen del log de cada túnel. Después de reiniciar la Mac o Docker hay que correr `make tunel` de nuevo, porque las URLs cambian. [sf] `DEMO_PUBLICA` e `isQuickTunnelHost`; las e2e aceptan `E2E_HTTP_USER` y `E2E_HTTP_PASSWORD`. Por el túnel pasaron 9 de 9 (registro, mail, compra simulada y arrepentimiento). Dentro de la demo, la IP de cada compra es la del contenedor del túnel, porque Caddy no confía en los encabezados que manda cloudflared.

---

### F21 — Catálogo y pedidos B2B en la tienda · 23–33 h

> **Objetivo:** que los mayoristas, los de consignación y los especiales vean en Mi cuenta su
> catálogo con sus precios y le manden al taller un pedido que entra al panel como cotización (D18).
> Va antes del despliegue (F17).

- [ ] **F21·1 [t3d] El sistema le entrega a la tienda el catálogo de cada cliente B2B, sin márgenes**
  - Para qué: que el cliente vea solo lo que puede comprar, con sus precios y sin los datos internos del taller.
  - Qué hacer:
    - La casilla `hasPortalAccess` de la ficha pasa a ser **"Catálogo en la tienda"**, solo para mayorista, consignación y especial (el portal del panel nunca se construyó: §8).
    - API de integración `GET /customers/{externalId}/catalog` (alcance nuevo `b2b:read`), con `externalId` = la cuenta del sitio vinculada a la ficha (D4). Sale de `CustomerCatalogService.forCustomer`: precio de Venta Directa por escala, **sin `markupPct` ni `profit`**. 404 si la cuenta no está vinculada, si la casilla está apagada o si el cliente es estándar.
    - Por producto: categoría, SKU, foto (la de su publicación en la tienda, si tiene: los productos del sistema no tienen foto propia) y, por pieza, los colores que se pueden elegir: los hijos activos de la línea de filamento de la pieza, la misma regla que Producción.
    - Para el mayorista, el compromiso del mes por categoría: unidades comprometidas, vendidas en el mes y si está suspendido.
    - `GET /customers/{externalId}/catalog.pdf`: el PDF de la ficha, sin las columnas internas.
  - Cierra cuando: hay tests de que la respuesta no trae márgenes ni ganancias, de que sin la casilla o con una cuenta sin vincular responde 404, y de que un mayorista suspendido en una categoría la ve sin el piso de escala.
  - Hecho así: `StorefrontB2bCatalogService` (módulo de integración) arma el catálogo desde `CustomerCatalogService.forCustomer` y lo copia campo por campo, así `markupPct` y `profit` no pueden salir. Trae `unitPriceCents` por escala (o `basePriceCents`), solo los productos con precio; `imagePath`, la primera foto de su publicación (los productos del sistema no tienen foto propia); `pieces`, las piezas cuyo filamento por defecto es una línea con colores activos (una pieza con un color fijo no pide nada); y `commitments`, unidades comprometidas, vendidas en el mes (`CustomerMonthlyVolume`) y suspensión. `GET /integrations/storefront/v1/customers/:externalId/catalog` y `catalog.pdf` piden el alcance nuevo `b2b:read`. Una cuenta sin vínculo, con la casilla apagada, inactiva o estándar da 404. **Registrar la clave del sitio ahora actualiza sus alcances** (`integration-key.ts register`): antes, un alcance nuevo no le llegaba a una clave ya registrada. La casilla sigue siendo `hasPortalAccess` en la base; en la ficha se llama "Catálogo en la tienda", dice si hay una cuenta de la tienda vinculada (`webAccountLinked`) y, si no, que el cliente se registre con el email de la ficha. Con el piso de escala, las filas de la escala no cambian: cambia el precio de las chicas (una unidad paga como diez). Tests: 6 de integración (contenido, sin márgenes, suspendido paga más, 404, PDF, sin alcance). `pnpm verify` 224 unitarios y 231 de integración.
- [ ] **F21·2 [sf] El cliente B2B ve su catálogo en Mi cuenta**
  - Para qué: que el cliente consulte sus precios cuando quiera, sin pedirle el PDF al taller.
  - Qué hacer:
    - `/mi-cuenta/catalogo` pide el catálogo con la cuenta de la sesión (nunca con un id que venga de la URL) y sin caché. El link de Mi cuenta aparece solo si el sistema devuelve un catálogo.
    - Productos agrupados por categoría, con foto, SKU, precio unitario por escala ("1 a 9 u.: $ …") y los colores de cada pieza, con la aclaración de que son precios con factura y que el taller confirma cada pedido.
    - Para el mayorista, una barra por categoría con el compromiso del mes ("Llevás 12 de 20 este mes") y el aviso si está suspendido en alguna.
    - Botón "Descargar PDF".
    - Con tienda3d caído, un mensaje claro en lugar del catálogo.
  - Cierra cuando: hay e2e de un mayorista habilitado que ve sus precios y su compromiso, y de una cuenta común que no ve el link y recibe "No encontramos esta página" en `/mi-cuenta/catalogo`.
  - Hecho así: [sf] `domain/b2b.ts` valida lo que llega con zod (lo que no está en el esquema se descarta) y arma la vista (`groupByCategory`, `tierLabel`, `commitmentProgress`). `server/b2b.ts` le pide al sistema el catálogo y el PDF con la cuenta de la sesión y sin caché. `/mi-cuenta/catalogo/` muestra el compromiso del mes con su barra y el aviso de suspensión, los productos por categoría con foto, SKU, precio por escala y los colores de cada pieza, y la aclaración de precios con factura; `/mi-cuenta/catalogo/pdf/` baja el PDF. Sin catálogo: "No encontramos esta página" (y 404 en el PDF); con el sistema caído, un mensaje claro. El link de Mi cuenta sale de `hasB2bCatalog()`, que usa una consulta liviana que no calcula precios ([t3d] `GET customers/:externalId/catalog-access`) y recuerda la respuesta 60 s (el "no", 10 s). Tests: 4 unitarios; e2e de un mayorista con ficha y cuenta del mismo email (vínculo, link, precios, compromiso y PDF) y de una cuenta común. Suite completa 62/62 en perfil de producción.
- [ ] **F21·3 [t3d] El pedido B2B entra al panel como cotización enviada**
  - Para qué: que el taller reciba el pedido ya cotizado con los precios del cliente y solo tenga que decidir.
  - Qué hacer:
    - API de integración `POST /b2b-orders` (alcance `b2b-orders:write`, idempotente por `externalId`). Valida que la casilla esté prendida, que el cliente pueda comprar cada producto y que cada color sea de la línea de su pieza (422 con el motivo). Crea una `Quote` en `SENT`, Venta Directa con factura (D18), con los precios que calcula el motor para ese cliente (no los que manda el sitio), y responde `{id, code}`.
    - `QuoteItem` guarda los colores por pieza (`filamentOverrides`, como la orden de producción) y una nota.
    - En Cotizaciones: filtro "Desde la tienda", contador en el menú de las que llegaron de la tienda y siguen enviadas, y los colores de cada ítem en el detalle.
    - Al aceptarla, rechazarla o vencer, sale `b2b_order.status_changed {externalId, code, status, totalCents, changedAt}` por el outbox, en la misma transacción. Si el equipo la ajusta (por ejemplo, la pasa a sin factura) antes de aceptarla, viaja el total nuevo.
  - Cierra cuando: hay tests de idempotencia, de producto no permitido y de color de otra línea (422), de que el precio es el del motor para ese cliente y de que aceptar emite el evento.
  - Hecho así: `Quote` suma `externalId` (único: el id del pedido en el sitio) y `createdById` pasa a ser opcional, porque el pedido lo manda el cliente; `QuoteItem` suma `filamentOverrides`. `StorefrontB2bOrdersService` atiende `POST /b2b-orders` (alcance `b2b-orders:write`): valida la casilla (`CATALOG_DISABLED`), que el cliente pueda comprar cada producto (`PRODUCT_NOT_ALLOWED`), que cada pieza con línea de color lleve un color activo de esa línea (`MISSING_COLOR`, `INVALID_COLOR`) y crea la cotización con `QuotesService.create`: `SENT`, Venta Directa, con factura, precios del motor. Responde `{id, code, totalCents, replayed}`. `setStatus` escribe `b2b_order.status_changed` en la misma transacción al aceptar, rechazar o vencer; volver a borrador no avisa. En el panel, la pestaña **De la tienda** en Cotizaciones (`?source=store`), la marca "Tienda" en la lista, el contador del menú (`GET /quotes/store-pending/count`) y, en el detalle, "Pedido de la tienda · se cobra en efectivo al retirar" y los colores de cada ítem. **Se apartó del plan en tres cosas:** el código es `Q-AAAA-NNNN`, el de las cotizaciones de catálogo (no `R-`); la nota es del pedido (`customerNotes`), no de cada ítem, porque los colores ya van con su selector; y hoy una cotización no se edita después de creada, así que el total que viaja es el del pedido: para cambiar el precio, el equipo la rechaza y hace otra. Tests: 12 de integración (cotización enviada con colores, precio del motor aunque el sitio mande otro, entrega repetida, los 4 rechazos, aviso al responderla, filtro, contador y colores, sin alcance). `pnpm verify` 224 unitarios y 241 de integración.
- [ ] **F21·4 [sf] El cliente arma su pedido desde el catálogo y sigue su estado**
  - Para qué: que el cliente pida solo, a sus precios, sin pasar por WhatsApp.
  - Qué hacer:
    - En Mi catálogo: cantidad por producto, color por pieza, una nota y un resumen con el total estimado según la escala de cada cantidad, con la aclaración de que se paga en efectivo al retirar (D19). El borrador queda en el navegador.
    - "Enviar pedido" lo guarda en el sitio y lo entrega por el outbox. Al confirmarse la entrega, guarda el código `Q-AAAA-NNNN` y le manda a la tienda un mail con el link a la cotización en el panel.
    - `/mi-cuenta/pedidos-mayoristas`: cada pedido con su código, fecha, estado y total. Con `b2b_order.status_changed` se actualiza y le llega un mail al cliente (aceptado, con el total, o rechazado).
  - Cierra cuando: con tienda3d apagado, el pedido llega al prenderlo; aceptarlo en el panel se ve en Mi cuenta en menos de 30 s y llega el mail; hay e2e de punta a punta.
  - Hecho así: [sf] Tabla `b2b_orders` (estados `PENDING`, `SENT`, `ACCEPTED`, `REJECTED`, `EXPIRED`, `FAILED`). Mi catálogo es un formulario: cantidad por producto, color por pieza (radios con la muestra del color), nota y resumen con el total estimado por escala (`unitPriceFor`), con captcha `pedido_mayorista` y hasta 20 pedidos por hora por cuenta. El borrador vive en `localStorage`, y los campos se habilitan cuando el formulario ya está hidratado, para que no se pierda lo cargado. `createB2bOrder` guarda y encola en la misma transacción; lo que manda el navegador solo sirve para mostrarle el pedido al cliente, porque el sistema valida todo y responde el total de verdad. **Se apartó del plan en una cosa:** el mail a la tienda no sale del worker (no tiene SMTP) sino del aviso `b2b_order.received {externalId, quoteId, code, totalCents}` que escribe el sistema al crear la cotización: el sitio guarda código y total y manda el mail con el link a la cotización (`panelQuoteUrl`). `b2b_order.status_changed` actualiza el estado (lo más viejo no pisa) y le escribe al cliente: aceptado con el total, que se paga en efectivo al retirar y dónde; rechazado o vencido, sin total. El worker ya no reintenta un 422: lo marca fallido (`afterAttempt(..., final)`) y `onRejected` deja el pedido en `FAILED` con el motivo a la vista. `/mi-cuenta/pedidos-mayoristas/` lista código, fecha, estado, líneas con colores y total; el link aparece junto a Mi catálogo. Tests: 5 unitarios y el 422 del worker; e2e de punta a punta (pedido con colores, cotización con colores en el panel, mail a la tienda, aceptado en Mi cuenta y por mail) y con tienda3d apagado ("Enviándolo al taller" y llega al prenderlo). Suite completa 66/66 en perfil de producción.

**Nota:** F21·5 (precios por cliente de un llavero) se descartó el 2026-12-12: con el llavero de catálogo como producto común (F24·3, D24), los precios por cliente ya lo calculan bien.

**Verificación:** verificación mínima de los dos repos y `make e2e` en verde con los casos nuevos: un mayorista habilitado ve su catálogo, manda un pedido con colores, el panel lo acepta y él lo ve en Mi cuenta; una cuenta común no ve nada de esto. Para usarlo en producción, cada ficha B2B necesita el email del cliente (en la base local lo tiene 1 de 7): lo carga la dueña en el sistema real.

---

### F22 — Medios de pago y antifraude · 48–71 h

> **Objetivo:** que la tienda cobre en efectivo en el local, por transferencia y con Mercado Pago,
> cada medio con su switch en el panel y con controles contra estafas (D19). MODO y Go Cuotas
> quedan integrados y apagados, sin conectar. Las credenciales de prueba se cargan al final
> (F22·8). Va antes del despliegue (F17).

- [ ] **F22·1 [sf] Está escrito cómo nos pueden estafar con los pagos y qué lo frena**
  - Para qué: que cada control antifraude tenga un motivo y una prueba que lo cubra.
  - Qué hacer: `docs/seguridad-pagos.md` con cada amenaza, su control, la tarea que lo implementa y el test que lo prueba:
    - aviso de pago falso o repetido;
    - monto, moneda o precio alterados;
    - un pago aplicado a otro pedido;
    - un pago que llega para un pedido vencido o cancelado;
    - comprobante de transferencia falso;
    - datos bancarios cambiados por phishing;
    - reservas falsas que traban el stock;
    - retiro en el local por otra persona;
    - contracargos;
    - tarjetas robadas y prueba de tarjetas;
    - bots que crean cuentas, mandan mails o reservan stock;
    - robo de cuenta;
    - alguien del equipo que confirma un cobro sin la plata;
    - filtración de credenciales.
  - Cierra cuando: cada amenaza tiene control, tarea y test asignados, y Pablo lo revisó.
- [ ] **F22·2 [t3d][sf] Cada medio de pago se prende o apaga con un switch en el panel**
  - Para qué: que el cliente elija cómo pagar entre los medios que la tienda tiene prendidos.
  - Qué hacer:
    - [t3d] En Tienda online → Ajustes, un switch por medio: efectivo, transferencia, Mercado Pago, MODO y Go Cuotas.
      - Cambiarlo pide el permiso de pagos (F22·3) y queda en auditoría.
      - Al lado de cada switch dice si el sitio tiene las credenciales de ese medio: el panel se lo pregunta por la API interna firmada. Sin credenciales, no se puede prender.
      - El sitio nunca ofrece un medio sin credenciales, aunque figure prendido.
    - [sf] `PaymentMethod` suma `CASH`, `MODO` y `GOCUOTAS`. El puerto de pagos pasa de un proveedor único (`PAYMENTS_PROVIDER`) a uno por medio; en local, los medios en línea quedan simulados hasta tener credenciales (F22·8).
    - Efectivo: solo con retiro en el taller y al mismo precio publicado (D19); el pedido queda "A pagar en el local".
    - [t3d] `WebOrder` acepta los medios nuevos y el panel muestra el medio en la lista y en el detalle.
    - Los pedidos mayoristas de F21 se pagan solo en efectivo, al retirar (D18).
  - Cierra cuando: hay e2e de que apagar un medio en el panel lo saca del checkout en segundos, de que un medio sin credenciales no se puede prender, de que con envío no aparece el efectivo y de que un pedido en efectivo llega al panel como "A pagar en el local".
  - Hecho así: [t3d] `EcommerceSettings` suma `cashEnabled`, `mercadoPagoEnabled` (prendido: es lo que había), `modoEnabled` y `goCuotasEnabled`, y la vista `store_settings` las columnas `cash_enabled`, `mercadopago_enabled`, `modo_enabled` y `gocuotas_enabled` (cambio compatible del contrato v1). Los medios de pago salen de los ajustes generales: `GET/PUT /web-catalog/settings/payments` con el permiso nuevo `ecommerce:payments` (migración y seed, solo admin), auditoría `EcommercePayments` y `catalog.changed`. Prender un medio en línea que estaba apagado le pregunta al sitio (`StorefrontPaymentsClient`, `POST /api/internal/payments/` firmado como los avisos, 3 s): sin credenciales, 422 `MISSING_CREDENTIALS`; si el sitio no responde, 422 `STOREFRONT_UNREACHABLE`; lo ya prendido no vuelve a preguntar. El efectivo exige el retiro, y el retiro no se apaga con efectivo prendido (422 `CASH_NEEDS_PICKUP`). `WebPaymentMethod` suma `CASH`, `MODO` y `GOCUOTAS`, y `WebOrderPayment`, `AWAITING_CASH`; el pedido que llega se valida con `paymentStartIssue` (el estado inicial tiene que ser el del medio y el efectivo, con retiro). En el panel, Tienda online → Ajustes suma la sección Medios de pago, con un switch por medio y, en los en línea, si la tienda tiene las credenciales. [sf] `domain/payments.ts` (`offeredPaymentMethods`, `paymentFitsDelivery`), `paymentReadiness()` y `paymentGatewayFor()` (Mercado Pago real o simulado; MODO y Go Cuotas, simulados en local hasta F22·6 y F22·7). El checkout muestra los medios ofrecidos (el efectivo, solo con retiro) y la compra rechaza uno que no lo esté. **Se apartó del plan en una cosa:** el checkout y la compra leen los ajustes sin caché (`getFreshStoreSettings`): en la suite completa, un medio apagado siguió apareciendo más de 30 s por el caché, y apagar un medio tiene que cortar en el acto. Efectivo: `AWAITING_CASH` ("A pagar en el local"), mail "lo pagás al retirar" con las indicaciones del retiro y el aviso de llevar el documento, y página del pedido con el monto. Tests: [t3d] 7 de integración de medios de pago, el cliente firmado, el efectivo por HTTP y las vistas; `pnpm verify` 220 unitarios y 216 de integración. [sf] 8 unitarios; e2e: el panel ve las credenciales, un medio apagado sale del checkout, el efectivo solo con retiro y una compra en efectivo de punta a punta. Suite completa 54/54 en perfil de producción. De paso, la verificación del captcha (F22·9) reintenta una vez ante una falla de red, con la misma clave de idempotencia: una corrida falló por un corte de red hacia Cloudflare. El criterio "un medio sin credenciales no se puede prender" se prueba en [t3d] con el sitio simulado: en local todo está simulado y listo.
- [ ] **F22·3 [t3d][sf] Un cobro manual no se puede confirmar sin la plata**
  - Para qué: que nadie entregue mercadería por un comprobante falso, y que nadie del equipo marque como cobrado un pedido sin el dinero.
  - Qué hacer:
    - Permiso nuevo `ecommerce:payments` (confirmar cobros, extender plazos y reembolsar), separado de `ecommerce:orders` y cargado por migración. Lo tiene solo el rol que defina la dueña.
    - Confirmar una transferencia pide el monto acreditado y el número de operación, con el aviso "Confirmá solo si lo ves acreditado en el homebanking: un comprobante no prueba nada". Si el monto no coincide con el total, no deja confirmar.
    - "Cobrado en efectivo", en el detalle de un pedido con retiro, pide el monto. La pantalla muestra a nombre de quién está el pedido y su DNI, para controlar quién retira.
    - Cada confirmación queda en auditoría (usuario, hora, monto y operación) y viaja al sitio con `order.payment_confirmed_manually`, con el medio.
    - Los datos de la transferencia salen solo de los ajustes, y el mail avisa que la tienda nunca pide transferir a otra cuenta ni por WhatsApp.
  - Cierra cuando: hay tests de que sin el permiso responde 403, de que con un monto distinto no confirma y de que la confirmación queda en auditoría; y un e2e de un pago en efectivo confirmado que el cliente ve pagado.
  - Hecho así: el permiso `ecommerce:payments` llegó con F22·2. [t3d] `POST /web-orders/:id/confirm-transfer` pide `{amountCents, operationNumber}` y el permiso de pagos (antes, `ecommerce:orders` y sin datos); `POST /web-orders/:id/confirm-cash` (nuevo) pide `{amountCents}` y solo vale para efectivo con retiro (`canConfirmCash`). Si el monto no es el total del pedido, 422 `AMOUNT_MISMATCH` y no cambia nada. `WebOrder` guarda `paidAmountCents` y `paymentReference` (migración); el historial dice "Transferencia confirmada: $ …, operación …" o "Cobrado en efectivo: $ …" con el usuario, la auditoría guarda monto y operación, y `order.payment_confirmed_manually` suma `method` y `amountCents`. El detalle del pedido muestra el DNI o CUIT de la cuenta (o "Sin DNI cargado") y lo confirmado. En el panel, los botones "Confirmar transferencia" y "Cobrado en efectivo" abren un diálogo con el total, el monto a cargar a mano y, en la transferencia, el número de operación y la casilla "La vi acreditada en la cuenta del negocio"; aparecen solo con el permiso de pagos. El parser de montos pasó a `lib/format`. Cambiar los datos para transferir (o prender la transferencia) escribe `store.bank_details_changed {changedAt, changedBy}` en el outbox. [sf] El aviso aplica también el efectivo (`AWAITING_CASH` → aprobado, con el mail de pago confirmado); `store.bank_details_changed` le manda a la tienda "Cambiaron los datos para transferir" con los datos nuevos, quién y cuándo; el mail y la página de la transferencia dicen que se confirma al verla acreditada y que la tienda nunca pide transferir a otra cuenta. Tests: [t3d] 3 de integración nuevos (monto y operación, efectivo con documento, sin permiso de pagos) más el aviso de datos bancarios, y 2 de dominio; `pnpm verify` 222 unitarios y 220 de integración. [sf] 140 unitarios; e2e: la compra en efectivo cobrada en el panel se ve pagada en Mi cuenta y el cambio de datos bancarios llega por mail; las e2e de transferencia confirman con monto y operación. Suite completa 56/56 en perfil de producción.
- [ ] **F22·4 [sf][t3d] Los pedidos sin pagar vencen solos**
  - Para qué: que nadie trabe stock con reservas que no va a pagar.
  - Qué hacer:
    - Efectivo y transferencia: mail de aviso a las 24 h y cancelación a las 48 h (D19), desde el worker. El sistema, al enterarse, cancela su pedido y libera el stock, con el mismo circuito que la cancelación de F14·5.
    - Mercado Pago, MODO y Go Cuotas: el link de pago vence a los 30 min y el pedido sin pago se cancela a las 2 h.
    - Con el permiso de pagos, el admin extiende el plazo 48 h más desde el panel; queda en auditoría.
    - Cada cuenta puede tener como máximo 2 pedidos sin pagar a la vez.
  - Cierra cuando: hay tests con el reloj simulado del aviso, de la cancelación con el stock devuelto en el sistema y de la extensión desde el panel, y de que la tercera reserva sin pagar se rechaza con un mensaje claro.
  - Hecho así: [t3d] `WebOrder` suma `paymentDueAt` y `paymentReminderAt`. Cada pedido nace con su plazo (`paymentDueAt()` en el dominio: 48 h en efectivo o transferencia, 2 h en línea) y `POST /orders` lo devuelve; los pedidos de antes quedan sin plazo y nada los toca. **Se apartó del plan en una cosa:** el vencimiento corre en el sistema y no en el worker del sitio, porque cancelar es del taller (§5.6). `WebOrderDeadlinesService` corre cada 5 min: `remindDue` escribe `order.payment_reminder` una sola vez por plazo y `expireDue` cancela lo vencido con `cancelOrder` (lo mismo que el admin, sin usuario, motivo "Venció el plazo para pagar"): el stock vuelve y el sitio se entera con `order.fulfillment_changed`. `POST /web-orders/:id/extend-payment` (permiso de pagos) suma 48 h desde el vencimiento o desde ahora, vuelve a habilitar el aviso, queda en el historial y en auditoría y escribe `order.payment_deadline_changed`. El panel muestra el vencimiento y el botón "Dar 48 h más para pagar". [sf] `Order.paymentDueAt`, el plazo en la página del pedido y en los mails de transferencia y efectivo, el mail de 24 h (con los datos para transferir o la invitación al taller) y el de más tiempo. Hasta 2 pedidos sin pagar por cuenta (`MAX_UNPAID_ORDERS`; cuentan pendientes, a transferir, a pagar en el local y rechazados, si no están cancelados). La preferencia de Mercado Pago vence a los 30 min. Tests: [t3d] 5 de integración con el reloj pasado a mano (plazos, aviso una sola vez, cancelación con stock, lo pagado no se toca, extensión y permisos) y 2 de dominio; `pnpm verify` 224 unitarios y 225 de integración. [sf] 144 unitarios; e2e de la tercera reserva rechazada y de la extensión que el cliente ve y recibe por mail. Suite completa 58/58 en perfil de producción.
- [ ] **F22·5 [sf][t3d] Mercado Pago completo y blindado**
  - Para qué: cobrar con tarjeta y dinero en cuenta sin que un aviso falso, un monto alterado o un contracargo terminen en mercadería entregada sin cobrar.
  - Qué hacer:
    - La firma `x-signature` es obligatoria también en localhost: hoy, sin `MP_WEBHOOK_SECRET`, el sitio no arranca fuera de localhost, pero en localhost acepta cualquier aviso. Además, una ventana de 5 min sobre `ts` frena las repeticiones (la función ya la admite, el webhook no la usa).
    - El estado se consulta siempre a la API, también al volver del checkout. Además del monto, se controlan la moneda (ARS), que `external_reference` sea el pedido y que un pago no se aplique a dos pedidos.
    - La preferencia lleva:
      - `Idempotency-Key`;
      - un vencimiento alineado con F22·4;
      - `statement_descriptor`;
      - `additional_info` con los ítems y el comprador, que alimenta el antifraude de Mercado Pago;
      - sin los medios en efectivo de Mercado Pago: Rapipago y Pago Fácil dejan el stock trabado varios días, y para eso está el efectivo en el local.
    - Si llega un pago aprobado de un pedido vencido o cancelado, no lo reabre: avisa al admin para reembolsar.
    - Ante un contracargo, el pedido queda "En disputa" y se avisa al admin. Si todavía no salió del taller, se frena la preparación.
    - Reembolso total o parcial desde el panel, con el permiso de pagos: el sistema avisa al sitio y el sitio lo pide a Mercado Pago.
    - Cada 10 min se concilian los pedidos con pago pendiente, por si se pierde un aviso.
  - Cierra cuando: hay tests de firma (válida, vieja, alterada y sin clave), de monto o moneda distintos, de aviso duplicado, de pago de un pedido cancelado y de contracargo; y un e2e con el pago simulado.
  - Hecho así: [sf] `MP_WEBHOOK_SECRET` es obligatoria con `PAYMENTS_PROVIDER=mercadopago`, también en localhost, y el webhook verifica siempre, con 5 min de ventana sobre `ts`. Atiende pagos y contracargos (`topic_chargebacks_wh`): el contracargo se busca en la API para saber de qué pago es, nunca se confía en el cuerpo. **Había un bug:** con `trailingSlash` de Next, el aviso a la URL sin barra recibía un 308; la `notification_url` y el README ahora llevan la barra. Las reglas están en `decidePayment` (dominio, pura): otra moneda, otro monto o un pago ya registrado en otro pedido no tocan el pedido; un segundo pago aprobado avisa que se cobró dos veces y no mueve nada, ni al devolverlo. Un pago aprobado con el pedido cancelado deja `paymentStatus` en `APPROVED` con la preparación en `CANCELLED`: no se reabre, la plata recibida queda a la vista y el botón Reembolsar aparece solo; el cliente recibe un mail de que se le devuelve. `charged_back` se lee por su detalle (`in_process` y `in_mediation` → `DISPUTED`, `reimbursed` → vuelve a `APPROVED`, `settled` → `REFUNDED`). El sitio no tiene panel, así que toda alerta (`alertStore`) va al historial, al panel por el aviso `payment_alert` y por mail a la tienda, una sola vez por mensaje. `Payment.refundedCents` guarda lo devuelto y viaja en `payment_updated`. Conciliación: `reconcilePayments` lee del proveedor los pedidos en línea impagos de hasta 3 días (cancelados incluidos, para ver pagos tardíos), los pagados de hasta 7 y los que están en disputa; `paymentsToReconcile` aplica lo que movió plata o el último intento, porque aplicar intentos viejos hacía ir y volver el estado con un mail cada vez. La clave de idempotencia de la preferencia pasó a ser por intento (`order-<id>-<intento>`): con `Date.now()` no protegía de nada. El pago simulado suma "Simular contracargo" y cobra el total exacto. [t3d] `WebOrderPayment.DISPUTED`, `WebOrder.refundedCents`, `POST /web-orders/:id/refund` con el permiso de pagos, para pagos en línea acreditados aunque el pedido esté cancelado. Un contracargo frena todo lo que no salió del taller, deja cancelar y llevar a entregado lo que ya está enviado, y suma al contador de atención. El panel muestra "En disputa", la alerta arriba y en el historial, lo reembolsado y el diálogo de reembolso. **Se apartó del plan en tres cosas:** en Checkout Pro `additional_info` es un texto libre, así que los ítems y el comprador van en `items` y `payer`, que es donde la preferencia los toma; el reembolso no va por outbox sino con una llamada firmada a `/api/internal/payments/refund/`, para que el admin vea en el momento si Mercado Pago lo hizo (con idempotencia si se reintenta); y la conciliación la dispara un cron del sistema a `/api/internal/payments/reconcile/`, porque el worker del sitio corre fuera de Next y no puede usar el servicio de pedidos. **Sin probar contra Mercado Pago real** hasta F22·8: todo esto se probó con la API reemplazada; no se sabe todavía si los reintentos de un aviso renuevan `ts` (si no lo hacen, la conciliación los cubre). Tests: [sf] 183 unitarios, entre ellos la ruta real del webhook con la firma válida, vieja, alterada y sin clave, y `decidePayment` con monto y moneda distintos, aviso duplicado, doble cobro, pedido cancelado y contracargo. [t3d] `pnpm verify` 230 unitarios y 251 de integración, con 10 nuevos de reembolso, disputa, pago tardío, alertas y conciliación. e2e con el pago simulado: reembolso parcial y total, contracargo y pago tardío, en escritorio y celular. Suite completa: 70 de 72; las 2 fallas fueron del test nuevo, que comparaba contra un espacio común y el formato de pesos usa uno duro. Corregido, el archivo pasó 6/6 contra el mismo ecosistema.
- [ ] **F22·6 [sf] MODO con el SDK v2**
  - Para qué: que el cliente pague desde la app de su banco, sin cargar la tarjeta.
  - Qué hacer:
    - Leer la documentación de MODO para comercios (`merchants.modo.com.ar`, SDK v2: credenciales, integración en el servidor y en el navegador, avisos) y anotar en esta tarea el flujo exacto antes de programar.
    - El servidor crea el payment request con el usuario y la clave de MODO (archivos de secretos), el monto calculado en el servidor y la referencia al pedido. El comprador va al site de pagos de MODO, que muestra el QR en la computadora y las apps en el celular, y vuelve a la tienda.
    - El pago se confirma solo del lado del servidor: el aviso de MODO se valida según su firma y el estado se consulta a la API, con las mismas reglas de monto, moneda, pedido y vencimiento que Mercado Pago. El reembolso usa su endpoint.
    - En local queda simulado hasta tener credenciales.
  - Cierra cuando: hay tests de aviso válido, alterado y duplicado, y de monto distinto; y un e2e con MODO simulado.
  - El flujo, según su documentación (leída el 30/10/2026):
    1. Token: `POST /v2/stores/companies/token` con `username` y `password`. Dura una semana y hay un límite de 10 pedidos cada 10 min: se reutiliza. Todo pedido a MODO lleva `User-Agent` con el nombre del comercio; sin él, lo rechaza.
    2. `POST /v2/payment-requests/` con `description`, `amount`, `currency` (solo `ARS`), `cc_code` (las cuotas), `processor_code` (el gateway) y `external_intention_id`, único por intento. Devuelve el `id`, de un solo uso.
    3. El comprador va a `site.modo.com.ar/checkout?id=…&callbackSuccess=…&callback=…`. Vuelve a una de las dos: la segunda es rechazo, error o abandono.
    4. El aviso trae `signature`, una JWS plana que se valida con las claves de `/v2/payment-requests/.well-known/jwks.json`. Las claves no se bajan en cada aviso. Hay que responder 200 enseguida; MODO reintenta solo ante 5xx, tres veces en 14 s.
    5. `GET /v2/payment-requests/:id/data` da el estado, con 600 pedidos cada 10 min, y solo para pagos terminados: `ACCEPTED`, `REJECTED`, `REFUNDED` y `PARTIAL_REFUND`.
    6. `POST /v2/payment-requests/:id/refund`, con `amount` si es parcial. No tiene clave de idempotencia.
    - Ambientes: preproducción en `merchants.preprod.playdigital.com.ar` y `site.preprod.modo.com.ar`; producción en `merchants.playdigital.com.ar` y `site.modo.com.ar`.
  - Hecho así: [sf] `ModoGateway` y sus reglas puras en `modo-rules.ts`. `MODO_USERNAME` y `MODO_PASSWORD` son archivos de secretos; `MODO_PROCESSOR_CODE`, `MODO_CC_CODE` (`1CSI` por defecto), `MODO_ENVIRONMENT` y `MODO_MERCHANT_NAME` son configuración. El sitio no arranca con los tres datos a medias, ni en producción con MODO de prueba; el panel solo deja prender MODO si están los tres. El token se guarda en memoria, se comparte entre cobros simultáneos y se renueva una hora antes de vencer o ante un 401. `/api/webhooks/modo/` valida la JWS con `jose`, solo con algoritmos asimétricos, y usa únicamente lo firmado, exigiendo que `id` y `status` coincidan con el cuerpo; si no puede leer las claves responde 500, porque no es una firma falsa. Responde 200 y aplica el pago con `after()`; lo que falle lo levanta la conciliación. La API no devuelve el pedido, así que `applyProviderNotice` busca el pago por su `id`: el payment request se guarda como `externalId` al crearlo. Tampoco devuelve la moneda, pero MODO solo acepta `ARS`. Las reglas son las mismas `decidePayment` de Mercado Pago. Conciliar pasa por cada intento guardado, porque MODO no busca por pedido, y al volver del checkout se hace lo mismo con ese pedido. Como no hay idempotencia, el reembolso lee el pago antes: si un intento anterior ya devolvió, no repite. El checkout dice "MODO y Apps Bancarias", como pide su guía de marca. **Se apartó del plan en cuatro cosas:** el SDK v2 no es un script en el navegador sino una redirección, así que no se carga nada de MODO en la tienda; las credenciales son usuario, clave y `processor_code`, no Client Id y Client Secret; el link dura 10 min, el máximo que acepta, no 30; y la documentación de MODO no trae contracargos entre sus estados ni sus avisos, así que un pago de MODO no llega solo a "En disputa": hay que preguntarle a MODO cómo se enteran los comercios, y mientras tanto el contracargo se ve en el gateway. **Falta confirmar en F22·8:** la documentación no muestra el cuerpo del aviso, así que `id` y `status` son el supuesto a verificar; tampoco muestra cómo se lista un reembolso total. El logo de MODO no está: sus archivos están en un link aparte. Tests: [sf] 216 unitarios: 33 de MODO, con la firma real contra claves generadas (válida, alterada, de otra clave, simétrica y con las claves caídas), la ruta del aviso, la pasarela con la red reemplazada, el reembolso que no se repite y el monto distinto. e2e con MODO simulado: se cobra, lo ve el panel y se devuelve, en escritorio y celular. Suite completa 74/74 en perfil de producción.
- [ ] **F22·7 [sf] Go Cuotas con la API Redirect V1**
  - Para qué: que el cliente pague en cuotas con su tarjeta de débito.
  - Qué hacer:
    - Leer la documentación de la API Redirect V1 (`gocuotas.com/api_redirect_docs`) y anotar en esta tarea el flujo exacto antes de programar.
    - El servidor:
      - se autentica con la clave de API de la sucursal, que va en un archivo de secretos;
      - crea el checkout con el monto en centavos calculado en el servidor, la referencia del pedido y las URLs de vuelta;
      - manda al cliente a la URL que devuelve Go Cuotas.
    - El aviso de pago llega a una URL con un token único por pedido, porque Go Cuotas no documenta una firma: sin un token válido, se descarta.
    - El estado se consulta siempre a la API, con las mismas reglas de monto, moneda, pedido y vencimiento que Mercado Pago.
    - La conciliación corre cada 10 min y busca por referencia. Si un pedido no aparece, queda pendiente: una ausencia nunca se toma como rechazo.
    - Reembolso por la API, si la tiene. Si no, se hace desde el portal de Go Cuotas y el panel lo registra.
    - En local queda simulado hasta tener credenciales.
  - Cierra cuando: hay tests de aviso con token válido, inválido y repetido, de monto distinto y de pedido ausente en la conciliación; y un e2e con Go Cuotas simulado.
  - El flujo, según su documentación (referencia, colección de Postman y preguntas frecuentes, leídas el 30/10/2026):
    1. Autenticación: `Authorization: Bearer <API_KEY>`. La clave es de la sucursal, una por entorno, y no vence; evita `/authentication` y los bloqueos cuando alguien cambia la contraseña del portal.
    2. `POST /api_redirect/v1/checkouts` con JSON: `amount_in_cents`, `order_reference_id`, `url_success`, `url_failure`, `email`, `phone_number` y `webhook_url`, los dos últimos opcionales. Devuelve `url_init`, adonde va el comprador. El mínimo es de $ 1.500.
    3. El aviso es un `POST` JSON con `order_reference_id`, `status`, `order_id`, `number_of_installments` y `amount_in_cents`. `approved` llega en el momento; `denied`, a los 30 min; `undefined` no se envía. Un carrito abandonado llega `denied` con `order_id` nulo. La referencia usa minúsculas y sus ejemplos, mayúscula inicial.
    4. `GET /orders/:id` da la orden; `GET /orders` la busca por `order_reference_id`, con `delivered_start` y `delivered_end` obligatorios.
    5. `DELETE /orders/:id`, con `amount_in_cents` si es parcial. Una orden se reembolsa una sola vez.
    - Base: `www.gocuotas.com` en producción y `sandbox.gocuotas.com` en pruebas.
  - Hecho así: [sf] `GoCuotasGateway` y sus reglas puras en `gocuotas-rules.ts`. `GOCUOTAS_API_KEY` es un archivo de secretos y `GOCUOTAS_ENVIRONMENT`, configuración; el sitio no arranca en producción con la de pruebas. Cada checkout lleva un `webhook_url` con el token por intento, un HMAC de la referencia con la clave de API: no hace falta una columna nueva. `/api/webhooks/gocuotas/` descarta el aviso sin token válido o de otro intento, y consulta la orden a la API; `applyProviderNotice` además controla que la orden sea de ese pedido. Las reglas son las mismas `decidePayment`. Conciliar busca cada intento por referencia; uno que no aparece queda pendiente, y un carrito abandonado no cambia nada: el pedido vence solo. Solo `approved` aprueba: un estado que no se entiende queda pendiente. Como Go Cuotas no informa lo devuelto al consultar, `applyPaymentUpdate` ya no deja bajar `refundedCents`, y el reembolso toma el resultado de lo que aceptó. El segundo reembolso de una orden se frena con `RefundNotAllowed` y un mensaje para el admin: el resto va por su portal. El checkout rechaza compras de menos de $ 1.500. **Se apartó del plan en dos cosas:** usa la clave de API, que no vence, en lugar de pedir un token con email y contraseña; y un carrito abandonado no se trata como rechazo, para no mandarle un mail de "rechazó el pago" a quien solo cerró la pestaña. **Falta confirmar en F22·8:** `GET /orders` documenta `status` como un texto, sin sus valores, y muestra un objeto donde se espera una lista; tampoco se sabe cómo se ve una orden reembolsada. Mientras tanto, una orden con otro estado queda pendiente. Tests: [sf] 246 unitarios: 30 de Go Cuotas, con el token válido, inválido, de otro intento y repetido, el monto distinto, el pedido ausente en la conciliación y el segundo reembolso. e2e con Go Cuotas simulado: se cobra, lo ve el panel y se devuelve, en escritorio y celular. Suite completa: 75 de 76; la falla fue "cada cliente ve solo sus compras" en celular, que se quedó sin tiempo cargando el registro, una pantalla que esta tarea no toca. Repetido 4 veces contra el mismo ecosistema pasó siempre, en 22 a 29 s, así que queda anotado como intermitente bajo carga, no como corregido.
- [ ] **F22·9 [sf] Las acciones humanas piden un captcha**
  - Para qué: que un bot no cree cuentas, mande mails, reserve stock ni pruebe tarjetas.
  - Qué hacer:
    - Cloudflare Turnstile (D20) en:
      - el registro, el reenvío de la verificación y la recuperación de la contraseña;
      - la solicitud de personalización;
      - la confirmación de la compra y el pedido mayorista (F21·4);
      - el ingreso, después de 3 intentos fallidos en 15 min desde la misma IP o para el mismo email.
    - El token se valida siempre en el servidor (`siteverify`) antes de hacer nada: una sola vez, con la acción esperada y el dominio de la tienda. Sin un token válido, la acción no corre y el formulario lo explica. Se suma a los límites por IP; no los reemplaza.
    - Si Turnstile no responde, la acción no corre y el formulario pide reintentar; la caída queda en el log.
    - La clave secreta va como archivo de secretos; la clave del sitio es pública. La CSP suma `challenges.cloudflare.com` en `script-src` y `frame-src`.
    - En local y en las e2e se usan las claves de prueba públicas de Turnstile (una que siempre pasa y otra que siempre falla).
  - Cierra cuando: hay tests de token válido, inválido, repetido y de otra acción, y e2e de que sin captcha no se registra ni se compra; la suite completa sigue en verde con las claves de prueba.
  - Hecho así: [sf] `domain/captcha.ts` (acciones, claves de prueba y `judgeSiteverify`: además de `success`, el token tiene que ser de esa acción, de ese dominio y de los últimos 5 min; los errores de configuración o de Turnstile dan `unavailable`) y `server/captcha.ts` (`siteverify` con la IP y una clave de idempotencia, 5 s de espera; si no responde, la acción no corre). El widget (`components/captcha`) toma la clave del sitio en cada pedido (el layout la publica dentro de un `Suspense`, así la imagen es la misma en local y en producción), aparece solo si Turnstile pide interactuar y un renglón de alto fijo dice "Verificando…": así no corre el botón de lugar. El botón de cada formulario se habilita con el token y, después de cada envío, el widget pide otro. Lo piden el registro, el reenvío de la verificación, la recuperación de la contraseña, la solicitud de personalización y la compra; el ingreso, a partir de 3 fallos en 15 min por IP o por email. Sin claves, el captcha queda apagado, y eso solo se permite en localhost; las claves de prueba de Cloudflare también, solo en localhost. CSP: `challenges.cloudflare.com` en `script-src` y `frame-src`. [infra] La clave del sitio de prueba en `compose.yaml` y la secreta de prueba como archivo (`init-local.sh`, función `fijo`); `docs/secretos.md` la suma. Tests: 10 unitarios (respuestas de Turnstile, verificación con `fetch` simulado, configuración, contador de fallos) y 6 e2e (registro y compra sin token, ingreso tras 3 fallos), más la suite completa: 50/50 en perfil de producción. Al correrla aparecieron dos fallas de las e2e de caídas que no eran del captcha: esperaban al panel y no a la API (`/api/health`) y les faltaba tiempo; quedaron corregidas.
- [ ] **F22·10 [sf][t3d] Lo que el mapa de amenazas prometía y faltaba**
  - Para qué: que cada control de `docs/seguridad-pagos.md` esté en el código y no solo escrito. Al revisar el mapa contra lo hecho aparecieron tres huecos.
  - Qué hacer:
    - Cada cobro manual y cada reembolso le llegan por mail a la tienda, con el monto y quién lo hizo (A14): es lo que detecta a alguien del equipo que marca un cobro sin la plata.
    - Un test de que la URL de vuelta escrita a mano no aprueba nada (A16).
    - Un test de que ninguna credencial llega al navegador, ni en el HTML ni en los scripts (A15).
  - Cierra cuando: los tres están en verde y el mapa marca esas amenazas como hechas.
  - Hecho así: [sf] `tellStore` manda a la tienda un mail por cada cobro manual y cada reembolso, con el monto y quién lo hizo; las alertas de pago usan el mismo camino. [t3d] `order.payment_confirmed_manually` suma `confirmedBy`, el nombre de quien confirmó. Tests nuevos: `tests/e2e/secrets-browser.spec.ts` compara los secretos locales contra todo lo que recibe el navegador en una compra, sin nombrar nunca un valor; `tests/e2e/mercadopago.spec.ts` prueba la URL de vuelta escrita a mano; el mail a la tienda se controla en los e2e de cobro en efectivo y de reembolso. `docs/seguridad-pagos.md` se revisó contra el código. **Queda afuera, a decidir por Pablo:** la IP del pedido como evidencia de contracargo, porque es un dato personal más y el texto de privacidad no la menciona. Verificación: [sf] 246 unitarios. [t3d] 230 unitarios y 250 de 251 de integración: la que faltó fue un tiempo agotado mientras la Mac estaba dormida, y su archivo pasó 13/13 repetido. Suite completa: 77 pasaron, 1 se saltea en celular a propósito y 2 fallaron. Una era el test nuevo, que esperaba el final de una respuesta en streaming: corregido, pasó 2/2. La otra fue "el registro valida los datos" en celular, un click agotado que esta tarea no toca: repetido, pasó 3/3, así que queda anotado como intermitente, no como corregido.
- [ ] **F22·11 [sf] Queda la IP de cada compra como evidencia ante un contracargo**
  - Para qué: tener un dato más para defender una venta cuando el titular de la tarjeta la desconoce, con plazo de borrado y avisado en la política de privacidad (D21).
  - Qué hacer:
    - El pedido guarda la IP desde la que se confirmó la compra.
    - La alerta de contracargo la muestra en el panel y en el mail a la tienda: es el único lugar por donde sale del sitio.
    - A los 12 meses se borra, en el worker del sitio.
    - La política de privacidad dice qué se guarda, para qué, cuánto tiempo y quién la recibe.
  - Cierra cuando: hay tests de que la alerta lleva la IP y de que una IP vencida se borra, y el mapa de amenazas y la política lo reflejan.
  - Hecho así: [sf] `orders.purchaseIp` guarda la IP que informa Caddy, solo si es una IP válida. `decidePayment` la suma a la alerta de contracargo, que llega al panel y al mail de la tienda; el cliente no la ve, porque su historial solo muestra eventos `status`. El worker la borra a los 365 días: revisa al arrancar y cada 6 h. Un `X-Forwarded-For` falsificado no cambia la IP guardada porque Caddy lo pisa; si F17 pone un proxy delante de Caddy, hay que declararlo en `trusted_proxies` o quedaría la IP del proxy. La política de privacidad dice qué se guarda, para qué y cuánto tiempo, y suma a Cloudflare, que recibe la IP por Turnstile y no estaba nombrado. El texto sigue siendo un borrador que aprueba la dueña. Los 12 meses los fijó Claude: la documentación de Mercado Pago no da un plazo de contracargo.
- [ ] **F22·8 [infra][sf] Los pagos se prueban con las credenciales de prueba**
  - Para qué: comprobar contra Mercado Pago de verdad, en su entorno de prueba, antes de desplegar.
  - Qué hacer:
    - Los usuarios de prueba de Mercado Pago, vendedor y comprador, van como archivos de secretos (`make secretos` no los genera: los carga Pablo).
    - Un túnel (cloudflared) para que los avisos lleguen al ecosistema local.
    - E2e contra el entorno de prueba: pago aprobado, pago rechazado, reembolso y un aviso falso rechazado.
    - Confirmar si los reintentos de Mercado Pago renuevan el `ts` de la firma (`docs/seguridad-pagos.md` [sf]).
    - El escaneo de ZAP de F16·2 sobre el checkout y los webhooks.
  - Cierra cuando: con las credenciales de prueba, un pago aprobado y uno rechazado se ven en la tienda y en el panel, y un reembolso vuelve.

**Verificación:** verificación mínima de los dos repos, `make e2e` en verde con los medios nuevos y cada amenaza de `docs/seguridad-pagos.md` con su test en verde.

**Lo que necesita la dueña:** la cuenta del negocio y una aplicación en "Tus integraciones", con sus usuarios de prueba (vendedor y comprador).

**Para conectar MODO o Go Cuotas más adelante** (hoy no se pide nada de esto, D19):

_MODO:_

1. Cuenta en un procesador compatible: Payway Ventas Online (ex Decidir) o Posnet Gateway (Fiserv). MODO también nombra Getnet y Line Payments. Con Payway:
   - alta en `mi.payway.com.ar`;
   - 24 h después, alta en Payway Ventas Online con el número de establecimiento "Vendé por internet" y el CUIT.
2. El formulario de alta de MODO para comercios:
   - tipo de integración "Desarrollo propio (SDK v2)";
   - URL del webhook: `https://<dominio de la tienda>/api/webhooks/modo/`;
   - pedir también las credenciales de preproducción y la app MODO Testing.
3. MODO manda en unas 48 h hábiles el usuario, la clave y el `processor_code`. Las cuotas que se ofrecen (`cc_code`) las elige la tienda; por defecto, una cuota sin interés. MODO no cobra comisión propia: se pagan las del procesador.

_Go Cuotas:_

1. Cuenta de comercio en Go Cuotas, con una sucursal para la tienda online que tenga habilitada la API Redirect V1.
2. La API Key de esa sucursal, de pruebas y de producción: está en Sucursales → Editar → "Ver ApiKeys de la sucursal".

---

### F23 — Cumplimiento legal de la tienda · 14–23 h

> **Objetivo:** que la tienda cumpla lo que exige vender a consumidores por internet, con términos
> que digan lo que la ley permite (D22). Todos los textos son borradores hasta que los validen los
> dueños (F23·7). Va antes del despliegue (F17).

**Base (relevada el 2026-11-01):** Disposiciones 954/2025 y 3/2026 (botón de arrepentimiento y atención al consumidor), Ley 24.240 (arts. 11, 34, 37 y 40) y Código Civil y Comercial (arts. 1109, 1115 y 1116). No hacen falta el botón de baja, que es para servicios, ni el enlace de la Resolución 274/2021, derogada por la Disposición 890/2025.

- [ ] **F23·1 [sf] Los términos dicen lo que la ley permite**
  - Para qué: que ninguna cláusula quede sin efecto por contradecir la ley del consumidor y que los términos coincidan con lo que el sitio hace hoy.
  - Qué hacer:
    - Reescribir en borrador, marcados como la política de privacidad:
      - jurisdicción: sacar la prórroga a Mendoza (art. 1109 del Código Civil y Comercial);
      - garantía: los 6 meses legales para productos nuevos en lugar de las 72 h;
      - devoluciones: revocar no le cuesta nada al consumidor (art. 1115);
      - formas de pago: sumar el efectivo en el local;
      - datos personales: remitir a la política de privacidad en lugar de resumirla;
      - modificaciones: una compra ya hecha sigue con los términos con los que se hizo.
    - Alinear las preguntas frecuentes.
  - Cierra cuando: los puntos 5, 8, 9, 11, 12 y 13 están reescritos y marcados como borrador, y las preguntas frecuentes no contradicen los términos.
  - Hecho así: [sf] `TERMS` en `content/pages.ts`, marcado como borrador en el comentario, igual que `PRIVACY`. Además de la lista, el punto 1 suma el domicilio (F23·4) y el 7 remite a las condiciones de personalización (F23·2).
- [ ] **F23·2 [sf] Cambios, garantía y personalizados tienen sus condiciones**
  - Para qué: que el cliente sepa qué puede devolver y cómo antes de comprar, y que un pedido a medida aclare quién responde por el diseño.
  - Qué hacer:
    - Página propia de cambios, devoluciones y garantía, en el pie del sitio: plazos, qué queda afuera, cómo se inicia y cuándo vuelve la plata.
    - Condiciones de personalización: quien manda un archivo declara que puede usarlo y la tienda puede rechazar un pedido.
    - El formulario de personalización las acepta, con fecha, como el registro acepta los términos.
  - Cierra cuando: la página está en el pie como borrador y una solicitud no se envía sin aceptar las condiciones, con un e2e que lo prueba.
  - Hecho así: [sf] `/cambios-y-devoluciones/` y `/condiciones-de-personalizacion/`, con `LegalPage`, que ahora usan también términos y privacidad. `quote_requests.acceptedConditionsAt` guarda la fecha de aceptación. La segunda página no va en el pie: se llega desde el formulario y desde los términos.
- [ ] **F23·3 [sf][t3d] El cliente se arrepiente de una compra con un botón, sin iniciar sesión**
  - Para qué: cumplir la Disposición 954/2025 y que revocar una compra no dependa de mandar un mail.
  - Qué hacer:
    - [sf] Un enlace "BOTÓN DE ARREPENTIMIENTO" visible en el primer acceso, en todas las páginas.
    - [sf] Un formulario sin registro previo: número de pedido y email de la compra, con captcha (D20) y un link a ese email para verificar la identidad (Disposición 3/2026).
    - [sf] Un código de la solicitud por el mismo medio, dentro de las 24 h.
    - [sf] Lo que no admite revocación se explica en pantalla: personalizados (art. 1116), compras para reventa y fuera de los 10 días corridos desde la entrega.
    - [t3d] La solicitud llega al panel como alerta y por mail a la tienda, frena la preparación y se resuelve con el reembolso de F22·5.
  - Cierra cuando: un e2e prueba que un cliente sin sesión revoca, recibe su código y el panel lo muestra y lo reembolsa, y que un pedido que no corresponde recibe la explicación.
  - Hecho así: [sf] `domain/withdrawal.ts` (plazo contado en días enteros de Argentina, motivos y código `ARR-XXXXXX`), `OrderWithdrawal` y `/boton-de-arrepentimiento/`, con el enlace en una franja arriba del encabezado de todas las páginas. El formulario responde lo mismo haya o no compra con esos datos, para no revelar pedidos ajenos; lo que no se puede revocar se explica en la pantalla del link, con la identidad ya verificada. Confirmar pide un botón, para que el antivirus de un correo que abre los links no revoque nada. [t3d] `web_orders.withdrawal*`, el aviso `withdrawal_requested` y `withdrawalOpen`: frena la preparación y la producción, pide atención y se termina al cancelar, con el reembolso total o con "Cerrar arrepentimiento" en el panel. Ese botón no estaba en el plan: hizo falta porque un pedido entregado y pagado en efectivo o por transferencia no se reembolsa desde el panel y quedaba pidiendo atención para siempre.
- [ ] **F23·4 [sf] La tienda dice quién vende y por dónde reclamar**
  - Para qué: que cualquier cliente sepa con quién contrata y cómo hacer un reclamo.
  - Qué hacer:
    - Titular, CUIT y domicilio (Pehuajó 1705, Godoy Cruz, Mendoza) en el pie y en los términos.
    - El mail de la tienda como canal de reclamos, con el área responsable y el horario de atención (art. 6 de la Disposición 954/2025: si la atención es solo electrónica, como esta, al menos 8 h de lunes a viernes).
    - Enlaces a Defensa del Consumidor, de la Nación y de Mendoza.
    - Data Fiscal (formulario 960/D) en la página principal: lo saca el titular con su clave fiscal de ARCA.
  - Cierra cuando: un e2e ve en el pie los datos del vendedor, el canal de reclamos y los enlaces, y lo que depende de los dueños tiene su lugar listo a la espera del dato.
  - Hecho así: [sf] `SELLER` en `content/site.ts`: lo que todavía es null (titular, CUIT, horario y Data Fiscal) no se muestra. Hay un solo enlace a Defensa del Consumidor, el nacional: Mendoza adhirió a esa ventanilla y su dirección vieja redirige a otro sitio. Suma el enlace a la ley, por la Resolución 104/2005.
- [ ] **F23·6 [sf] Mayoristas y consignatarios tienen sus condiciones por escrito**
  - Para qué: dejar por escrito lo que la ley del consumidor no cubre en una compra para reventa.
  - Qué hacer:
    - Borrador de condiciones para mayoristas: compromiso del mes, precio con factura, pago solo en efectivo y vencimiento del pedido (D18, D19).
    - Borrador de condiciones de consignación: de quién es la mercadería, cómo se rinde y cómo se devuelve.
    - Se ven en el catálogo B2B de Mi cuenta.
  - Cierra cuando: un cliente B2B ve sus condiciones en Mi cuenta, marcadas como borrador.
  - Hecho así: [sf] `B2B_CONDITIONS` en `content/pages.ts`, por tipo de cliente, en un desplegable de Mi catálogo. Salen de lo que hace el sistema: precios con factura, ajuste antes de aceptar, efectivo y suspensión por categoría. La liquidación de consignación no está definida en ningún lado: dice "en los plazos que acordemos" y queda como decisión de los dueños, porque el formulario de pedido igual dice que se paga en efectivo al retirar.
- [ ] **F23·7 [sf] Los dueños validan los textos**
  - Para qué: que nada legal se publique sin que lo hayan leído y aceptado quienes responden por la tienda.
  - Qué hacer:
    - Un documento para los dueños, en lenguaje simple, con todos los borradores y lo que cada uno tiene que confirmar: política de privacidad (F13·7, F22·11), términos, cambios y garantía, personalización y condiciones B2B.
    - Sumarle lo que no se pudo confirmar, con lo que se sabe de cada punto, para que decidan ellos:
      - si un producto del catálogo con colores a elegir cuenta como personalizado (art. 1116);
      - el registro de bases de datos en la AAIP;
      - el libro de quejas online en Mendoza;
      - la vigencia de la Resolución 104/2005;
      - los datos de Defensa del Consumidor en los comprobantes (Ley 9677 de Mendoza).
    - Al validar cada texto, sacarle la marca de borrador y dejar registrada la fecha.
  - Cierra cuando: cada texto tiene la validación de los dueños con fecha y no queda ninguna marca de borrador en el sitio.

**Nota:** F23·5 (lámparas: situación eléctrica e instrucciones) se descartó por decisión de los dueños el 2026-11-01: se venden igual y los textos no tocan el tema.

**Verificación:** verificación mínima de los dos repos, `make e2e` en verde con el botón de arrepentimiento y cada texto legal con su validación registrada.

**Lo que necesitan los dueños:** titular y CUIT de la tienda, horario de atención y el formulario 960/D de ARCA.

---

### F24 — Llaveros personalizados por tandas · 9–15 h

> **Objetivo:** que la cotización de llaveros personalizados cobre las tandas completas al precio de
> tanda y el resto al precio individual, que el cliente vea un solo renglón y que el llavero de
> catálogo se cotice como cualquier producto (D24).

- [ ] **F24·1 [t3d] La cotización de llaveros personalizados cobra tandas y sueltos**
  - Para qué: que un pedido de 37 llaveros cobre 7 tandas al precio de su escala y los 2 restantes al precio de un llavero individual.
  - Qué hacer:
    - Precio de la tanda: la placa entera, más insumos, armado y gestión por `keychain_batch_size`, con el markup de la escala de la cantidad total; redondeado por tanda.
    - Precio individual: las piezas individuales, más insumos, armado y gestión de una unidad, con el markup de la escala 1-4.
    - Total del renglón: tandas × precio de tanda, más sueltos × precio individual, más el cargo de diseño una sola vez. De 1 a 4, todo al precio individual.
    - Las piezas individuales son obligatorias, en el formulario y en el servidor.
    - La tabla "Precios por escala" muestra el precio individual y el de la tanda de cada escala, y la composición de la cantidad pedida.
  - Cierra cuando: hay tests de la regla (4, 5, 37 y 50 llaveros) y de integración de la cotización y de la tabla, y una cotización de 37 llaveros da 7 tandas y 2 sueltos.
  - Hecho así: `splitKeychainLot` y `keychainLotTotal` (`keychain-scale-tiers/keychain-lot.ts`) son la regla. `QuotesService.buildKeychainRow` arma el renglón con dos bases (`keychainCosts`): un llavero con sus piezas individuales y una tanda con la placa entera, más insumos, armado y gestión × N; cada una pasa por `computeUnitPrice` con su markup, así que el redondeo es por tanda y por suelto. El ítem guarda el promedio por llavero en `unitPrice` y el desglose en `pricingBreakdown.keychain`. `keychainMatrix` devuelve el precio de un suelto y el de una tanda por escala. El cotizador exige piezas individuales, y las de la tanda desde la primera tanda.
- [ ] **F24·2 [t3d] El cliente ve un solo renglón de llaveros personalizados**
  - Para qué: que la cotización que recibe el cliente diga "Llaveros personalizados × 37" con su total, y que el desglose quede para el admin.
  - Qué hacer:
    - La cotización guarda un solo ítem con la cantidad total y el total; tandas, sueltos y sus precios van en el desglose.
    - El PDF muestra ese renglón con cantidad y total, sin precio unitario, sin piezas ni insumos y sin la nota de la tanda.
    - El detalle de la cotización en el panel muestra el desglose completo.
  - Cierra cuando: un test del PDF prueba que el renglón no trae precio unitario ni componentes, y el detalle del panel muestra tandas y sueltos.
  - Hecho así: el ítem ya era uno solo desde F24·1. El PDF arma cada renglón con una función pura (`pdf-item-row.ts`, con su test): un llavero con `batches` va sin precio unitario, sin componentes y sin la nota de tanda; los de antes de F24 se ven como se emitieron. En el panel, el renglón dice "Llaveros personalizados — 7 tandas de 5 (escala 25-49) + 2 sueltos" y marca el precio unitario como promedio, y el desglose del admin muestra tandas × precio, sueltos × precio y el costo y precio de cada base.
- [ ] **F24·3 [t3d] Un llavero de catálogo se cotiza como cualquier producto**
  - Para qué: que un llavero que no es personalizado use el markup de su categoría, como el resto del catálogo.
  - Qué hacer:
    - Sacar el tipo "llavero" de producto: la pantalla "Nuevo llavero", las dos secciones de piezas del editor, la grilla de precios por escala y el caso especial en la cotización de producto, el precio publicado y la producción.
    - Una migración convierte los productos tipo llavero en productos comunes con sus piezas individuales ("Llavero prueba" es el único).
  - Cierra cuando: no queda código que trate distinto a un producto llavero y los tests de precios, cotización y producción siguen en verde.
  - Hecho así: la migración `20261214000000_llavero_producto_comun` borra las piezas de tanda y saca `products.kind`, `product_pieces.scope` y sus dos enums ("Llavero prueba" queda con su pieza individual). Se fueron la pantalla "Nuevo producto tipo llavero", las dos secciones de piezas del editor, el costo por dos bases (`/products/:id/keychain-costs`, `forKeychainBases`, `select-pieces`), la grilla de escalas en los precios del producto, el caso especial en la cotización de producto, el plan de piezas por escala en producción y `resolveScope`/`pickScope`. La grilla de escalas queda para el cotizador de llaveros personalizados. Los tests del llavero de catálogo pasan a probar que se fabrica como cualquier producto.

**Verificación:** `pnpm verify` de tienda3d en verde y una cotización de 37 llaveros que da 7 tandas y 2 sueltos.

---

### F17 — Despliegue en EC2 · 16–24 h (solo si F16 da "sí")

- [ ] **F17·1 Infraestructura AWS**
  - Qué hacer:
    - EC2 del tamaño de F16·4, con EBS gp3 cifrado y Elastic IP.
    - Security Group con solo 80/443. **Sin SSH**: acceso por **SSM Session Manager**.
    - Rol IAM con `ssm:GetParametersByPath` sobre `/tienda-plastik/prod/*`, `kms:Decrypt` (vía SSM) y `s3:PutObject` en el bucket de backups.
    - Todo documentado (idealmente con Terraform o, como mínimo, con los pasos en `docs/aws.md`).
  - Cierra cuando: se entra a la instancia por Session Manager sin ningún puerto 22 abierto.
- [ ] **F17·2 Sistema base**
  - Qué hacer: Docker Engine con el plugin compose, actualizaciones de seguridad automáticas, zona horaria de Argentina, rotación de logs y usuario sin root para el despliegue.
  - Cierra cuando: `docker compose version` funciona y las actualizaciones automáticas están activas.
- [ ] **F17·3 Secretos de producción**
  - Qué hacer: cargar los parámetros `SecureString` (§5.8) y crear `fetch-secrets.service` (systemd, oneshot, antes de compose), que escribe en tmpfs.
  - Cierra cuando: después de un reboot los secretos están en `/run/tienda-plastik/secrets` y no hay ninguno en el disco.
- [ ] **F17·4 Imágenes**
  - Qué hacer: **sin GitHub Actions**. Build desde la máquina de desarrollo con `docker buildx build --platform <D11> --push` hacia GHCR privado (tags inmutables por commit), o build en la instancia. Decidir y documentar en `scripts/release.sh`.
  - Cierra cuando: un despliegue es `docker compose pull && docker compose up -d` con versión conocida, y se puede volver a la anterior.
  - Hallazgo de F16·6: el sitio arma `metadataBase` con `SITE_URL` al construir la imagen, y hoy no se le pasa, así que el enlace canónico y los de redes apuntan a `http://localhost:3100`. La imagen de producción tiene que construirse con el `SITE_URL` real.
- [ ] **F17·5 Dominios y TLS**
  - Qué hacer:
    - Caddy con Let's Encrypt para `sistema.tiendaplastik.com` (protegido según D8).
    - El sitio se publica primero en un subdominio de prueba (por ejemplo `nueva.tiendaplastik.com`) hasta F20.
    - Mails con SPF, DKIM y DMARC del dominio (D10).
  - Cierra cuando: SSL Labs da A, y los mails de prueba llegan sin caer en spam.
- [ ] **F17·6 Backups y monitoreo**
  - Qué hacer:
    - Cron de `scripts/backup.sh` a S3 cifrado, con ciclo de vida de 30 días diarios y 12 mensuales.
    - Snapshots de EBS con Data Lifecycle Manager.
    - Monitor de disponibilidad externo gratuito con aviso por mail, y alarmas de CPU y disco.
  - Cierra cuando: se restaura un backup de S3 en un ecosistema local.

### F18 — Base en RDS · 6–10 h (largo plazo)

- [ ] **F18·1** Crear RDS PostgreSQL 16 en subred privada, cifrada, con backups automáticos, `rds.force_ssl=1` y Security Group solo desde la EC2.
- [ ] **F18·2** Correr `db/init/00-roles.sh` contra RDS con el usuario _master_; no requiere superusuario (§5.3).
- [ ] **F18·3** Ventana de corte: modo mantenimiento, `pg_dump` de las dos bases, `pg_restore`, URLs nuevas en SSM (`sslmode=verify-full` con el bundle de AWS), reinicio y verificación. Después, quitar el servicio `db` del compose.
- [ ] Cierra cuando: las e2e de F16·1 pasan contra RDS y el backup automático de RDS está verificado.

### F19 — Medios de pago en producción · 4–8 h

> La integración y el antifraude de cada medio se hacen en local, en F22 (D19). Acá quedan las
> credenciales y la prueba con plata real.

- [ ] **F19·1** Cargar en SSM las credenciales de producción de Mercado Pago (`mp_access_token`, `mp_webhook_secret`) y Turnstile (clave del sitio y secreta, D20), y prender el switch de Mercado Pago en el panel.
- [ ] **F19·2** Configurar el webhook de producción de Mercado Pago en su aplicación.
- [ ] ~~**F19·3** Rechazos, reintento de pago, reembolsos y contracargos.~~ Pasa a F22·5 (D19).
- [ ] **F19·4** Checklist de salida: descriptor de la tarjeta, URLs de retorno, control de monto e idempotencia, alertas de pagos en el mail de la tienda.
- [ ] Cierra cuando: un pago real de monto mínimo con Mercado Pago se aprueba, se ve en el panel y se reembolsa.

### F20 — Lanzamiento y baja del WordPress · 6–10 h

- [ ] **F20·1** Congelar cambios en WooCommerce y repetir F9 con los datos del día.
- [ ] **F20·2** Pasar el DNS de `tiendaplastik.com` a la EC2. Verificar las redirecciones heredadas (`/mi-cuenta/`, `/shop/`, `/etiqueta-producto/`…), Search Console y el sitemap.
- [ ] **F20·3** Exportar los pedidos y clientes históricos de WooCommerce como registro (no se migran a cuentas).
- [ ] **F20·4** Apagar el WordPress de Hostinger después de 30 días sin incidentes, con un backup final guardado.
- [ ] Cierra cuando: el sitio público es el storefront y no hay errores 404 en Search Console por URLs viejas.

---

## 7. Riesgos

| Riesgo                                                                                                  | Impacto                                                           | Mitigación                                                                                                                |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Los precios de la web cambian al pasar a Venta Directa (redondeo hacia arriba a 50 y markups actuales). | La dueña ve precios distintos a los de hoy.                       | Reporte F9·3 antes de publicar; los ajustes se hacen en markups o categorías del sistema.                                 |
| El sistema tiene 1 solo color de filamento cargado.                                                     | No se puede publicar nada con colores.                            | F9·1 antes de F9·2.                                                                                                       |
| F-30 no tiene una solución conocida todavía.                                                            | Sin imagen de producción de la web no hay prueba integral ni EC2. | F2·1 es lo primero de F2; si se traba, construir la web del sistema con `next start` sobre el build completo como plan B. |
| El checkout depende de que tienda3d responda (D2).                                                      | Si el sistema se cae, no se vende.                                | Los dos corren en el mismo host; mensaje claro y monitoreo en F17·6.                                                      |
| Datos personales en dos bases (cuentas en el sitio y clientes en el sistema, D4).                       | Más superficie ante una filtración.                               | El sistema guarda solo nombre, email, teléfono y documento (nunca contraseñas); backups cifrados.                         |
| El panel de gestión pasa de estar solo en el taller a estar en internet.                                | Más exposición.                                                   | D8 (capa extra gratuita), bloqueo por intentos y cookies `Secure`.                                                        |
| Tamaño del trabajo (≈200–300 h en local).                                                               | Mucho tiempo sin nada utilizable.                                 | Fases con valor propio: al terminar F12, el catálogo ya sale del sistema; F13–F15 se pueden priorizar.                    |
| Una sola instancia (límites, sesiones y crons en memoria o en la base).                                 | No escala horizontalmente.                                        | Aceptado para este volumen; si hace falta, Redis para límites y _leader election_ para crons.                             |
| Next 16.0.0 en tienda3d y 16.4.x en el storefront.                                                      | Diferencias de comportamiento entre los dos.                      | Opcional: alinear versiones en F2.                                                                                        |

---

## 8. Fuera de alcance

- **Portal B2B dentro del panel** (`customer-portal.md`, 7.A–7.D): lo reemplaza F21, que lleva el catálogo y los pedidos de los clientes B2B a la tienda (D18).
- Cotización en línea de envíos con Correo Argentino: sigue la tarifa fija o "a coordinar" de los ajustes.
- Producción automática al pagar y stock terminado que se carga solo al cerrar una orden de producción (D9).
- Integraciones reales con MercadoLibre, ARCA y WhatsApp, y facturación electrónica.
- Conectar MODO y Go Cuotas: altas de la dueña, credenciales, prueba contra sus entornos y cómo avisan los contracargos. El código queda hecho y apagado (D19); lo que hay que confirmar al conectarlos está en `docs/seguridad-pagos.md` [sf].
- Alta disponibilidad o más de una instancia.
- Migrar los pedidos y cuentas históricos de WooCommerce a cuentas nuevas (F20·3 solo los exporta).
- Los bugs de stock de insumos que no afectan este flujo (signo del ajuste manual, `PATCH` de `currentStock` sin movimiento): quedan para un plan propio.

---

## 9. Bitácora

| Fecha      | Fase   | Nota                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-10-26 | —      | Plan creado a partir del relevamiento de los dos sistemas y la base local en uso. Decisiones T1–T11 de Pablo; D1–D12 propuestas, a confirmar en F0·3.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 2026-10-27 | F0     | Decisiones definidas (§3): D4 cambia a clientes del sistema y D16 pide cuenta para las solicitudes; el resto, como se proponía. Sin GitHub Actions: verificación con hooks locales. Rama `unificacion` en [t3d] y [sf], rama por defecto mientras dure el trabajo. Títulos de tareas reescritos como resultados, con su "Para qué", para el tablero.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2026-10-27 | F0·4   | Línea de base en verde. [t3d]: typecheck y lint ok, 131/131 unitarios (12 suites), 24/24 de integración (5 suites, Postgres 16 temporal). [sf]: typecheck y lint ok, 61/61 unitarios, 18/18 e2e (escritorio + celular) contra la imagen de producción. Sigue abierto F-30 (imagen de producción de la web de [t3d]), que es F2·1.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2026-10-28 | F5     | Fase cerrada: publicaciones con miembros, opciones de color por línea de filamento, opciones informativas, variantes con SKU `-VNN`, categorías de la vidriera, publicar/ocultar con checklist y ajustes de venta, todo bajo `/web-catalog` con tests de integración. Decisiones de implementación: lo que tiene variantes no se borra sino que queda inactivo (miembro, opción de color, atributo, valor) y la pausa manual de una variante (`pausedByAdmin`) sobrevive a la regeneración.                                                                                                                                                                                                                                                                                     |
| 2026-10-28 | F6     | Fase cerrada: fotos en el volumen `media` con control de path traversal (texto y `realpath`), subida con conversión a WebP sin EXIF (`sharp`, probado en la imagen Alpine), galería ordenable, foto por color y por categoría, y lectura autenticada para el panel. Probado de punta a punta en el ecosistema por `sistema.localhost`; el sitio ve el volumen de solo lectura. `make dev` pasa `-V` para que una dependencia nueva llegue a los `node_modules` de desarrollo. El hook de formato reescribía `pnpm-lock.yaml`: queda en `.prettierignore`.                                                                                                                                                                                                                       |
| 2026-10-28 | F7     | Fase cerrada: precio web = Venta Directa a cliente normal, cantidad 1, del mismo cálculo que el panel de precios; motivos de `NO_PRICE` con cómo resolverlos; recálculo automático con `@AffectsPrices` en las 15 escrituras de §4.3 (debounce de 2 s, cron de 10 min y botón), historial con causa y alertas en el listado. Los criterios "el panel muestra" de F7·3 y F7·4 se cumplen con las pantallas de F8 (F8·4 y F8·3).                                                                                                                                                                                                                                                                                                                                                  |
| 2026-10-28 | F8     | Fase cerrada: panel "Tienda online" en tienda3d (listado de publicaciones con alertas, editor con cinco pestañas, sección en la ficha del producto con el interruptor "Visible en la tienda", categorías y ajustes). Recorridos automatizados con Playwright en el ecosistema, sin errores de consola, con capturas en `anexos/capturas/`. F8·4 se hizo antes que F8·2 (el criterio de F8·2 necesitaba el editor). Los criterios que dependían de otras fases pasaron a ellas: las 13 publicaciones migradas a F9 y el checkout a F12. Correcciones al pasar: `formatDateTime` de 24 h (es-AR mostraba 13:14 como 01:14), montos en formato argentino, detalle de validación en los toasts, y en [infra] el watch de la API de desarrollo ve los cambios de `@tienda3d/shared`. |
| 2026-10-28 | F10    | Fase cerrada: esquema `storefront_v1` con ocho vistas `security_barrier` que muestran solo lo publicado y vendible, permisos del lector reaplicados en cada migración (`grants-reader.sql` + `READER_DB_ROLE` en infra) y tests de contrato como el lector (lee las vistas, no ve `public`, no escribe, columnas fijadas en el test). Probado en el ecosistema con el `storefront_reader` real. Contrato documentado en `docs/contrato-storefront-v1.md`, con los vectores de la firma de F11.                                                                                                                                                                                                                                                                                  |
| 2026-10-28 | D12    | Respuestas de Pablo al pedido de F0·5: colores se amplían en el sistema (la tienda solo ofrece los del sistema), precios OK, productos nuevos los publica la dueña desde el sistema. La base de tienda3d de este equipo no es la del sistema en uso: F9·1 y F9·2 se corren en local con su OK, y la conciliación con datos reales (F9·3) se hace al final con un dump de Camila. F1·5 (rotar claves de la base) pasa al despliegue. Workflows del tablero activados.                                                                                                                                                                                                                                                                                                            |
| 2026-10-28 | F9     | Base local de tienda3d (`:5432`, 38 productos, OK de Pablo) copiada al ecosistema con `pg_dump`/`pg_restore` (dueño `tienda3d_owner`), reemplazando los datos de prueba; `tienda3d-migrate` aplicó las 10 migraciones pendientes, los permisos y la clave del sitio. Comparada tabla por tabla contra el origen: igual salvo los 4 permisos de la tienda online. El seed había renombrado un canal y agregado el producto de demo: se revirtió en la copia y se corrigió el seed (F9·1). Al panel del ecosistema se entra con el admin de esa base.                                                                                                                                                                                                                             |
| 2026-10-29 | F21    | Fase nueva a pedido de Pablo (D18): los clientes B2B ven su catálogo con sus precios en Mi cuenta de la tienda y mandan pedidos que entran al panel como cotización enviada. Definido: en la tienda (no en el panel); mayorista, consignación y especial con la casilla de la ficha; precio con factura; colores por pieza; compromiso del mes a la vista; mails y contador; antes del despliegue. Reemplaza al portal del panel (§8).                                                                                                                                                                                                                                                                                                                                          |
| 2026-10-29 | F22    | Fase nueva a pedido de Pablo (D19): efectivo en el local, transferencia, Mercado Pago, MODO (SDK v2) y Go Cuotas, cada uno con switch en el panel, con un mapa de amenazas y sus controles antifraude; mayoristas solo en efectivo; lo que no se paga vence a las 48 h; las credenciales de prueba, al final. F19 queda solo para producción.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 2026-10-29 | F22·9  | Captcha anti bot en las acciones humanas de la tienda con Cloudflare Turnstile (D20), validado en el servidor. Pablo confirma las estimaciones de F21 y F22 y pide arrancar.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2026-10-30 | F21    | Fase cerrada: los clientes B2B con la casilla "Catálogo en la tienda" ven en Mi cuenta su catálogo con sus precios, colores y compromiso del mes, bajan el PDF y mandan pedidos que entran al panel como cotización enviada; el taller responde y el cliente lo ve y lo recibe por mail. Se paga en efectivo al retirar. Para usarlo, cada ficha necesita el email del cliente.                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-10-30 | F22·5  | Mercado Pago blindado: firma obligatoria también en localhost, controles de moneda, monto y pedido, contracargos en disputa, pagos tardíos sin reabrir, reembolso desde el panel y conciliación cada 10 min. Se corrigió un 308 en el aviso. Falta probarlo con credenciales reales (F22·8).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2026-10-30 | F22·6  | MODO integrado contra su documentación real: redirección al site de pagos, aviso firmado con JWS y estado por API. Corrige el plan: no hay script en el navegador, las credenciales son usuario, clave y `processor_code`, y su documentación no trae contracargos. Falta confirmar el cuerpo del aviso con credenciales de prueba (F22·8).                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-10-30 | F22·7  | Go Cuotas integrado con la API Redirect V1: clave de API en lugar de token, aviso con token por intento y estado por API. Una orden se reembolsa una sola vez. Falta confirmar los valores de `status` de sus órdenes con la clave de pruebas (F22·8).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 2026-10-31 | F22·10 | Revisado el mapa de amenazas contra el código: faltaban el mail a la tienda por cada cobro y reembolso y dos tests. La IP del pedido queda afuera hasta que Pablo decida.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-11-01 | F22    | Pablo aprueba el mapa de amenazas y decide: MODO y Go Cuotas quedan hechos y apagados, sin conectar, así que F22·8 y F19 se reducen a Mercado Pago (D19); y la IP de cada compra se guarda como evidencia, con aviso en la política de privacidad (D21, F22·11).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 2026-11-01 | F22·11 | La IP de cada compra queda como evidencia: se guarda en el pedido, sale solo en la alerta de contracargo y el worker la borra a los 365 días. La política de privacidad lo avisa y suma a Cloudflare, que faltaba.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-11-01 | F23    | Fase nueva a pedido de Pablo (D22): botón de arrepentimiento, términos corregidos, condiciones de cambios, personalización y B2B y datos del vendedor. Todos los textos van como borradores que validan los dueños.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 2026-11-01 | F23·5  | Descartada: las lámparas se venden igual y los textos no tocan el tema. La tienda no tiene estudio jurídico ni contador, así que F23·7 queda como validación de los dueños. F23·4 suma el domicilio y el mail como canal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-11-01 | F23·3  | Botón de arrepentimiento sin iniciar sesión, con verificación por mail y código. Suma "Cerrar arrepentimiento" al panel, que el plan no tenía.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 2026-11-01 | F23·7  | Textos en borrador hechos (F23·1 a F23·6). El documento para los dueños ya está, con los datos que faltan y sus decisiones: titular, CUIT, horario, Data Fiscal y cómo se paga la consignación. Falta su validación.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2026-11-10 | F16·6  | Tarea nueva a pedido de Pablo (D23): un túnel rápido de Cloudflare para que los dueños prueben la tienda, el panel y el correo desde su computadora, con contraseña y pago simulado.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2026-11-10 | F16·6  | `make tunel` hecho y probado desde afuera. Hallazgo para F17·4: el enlace canónico del sitio apunta a localhost porque la imagen se construye sin `SITE_URL`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 2026-12-12 | F21·5  | Tarea nueva a pedido de Pablo: los precios por cliente de un llavero sumaban la pieza individual y la placa entera sin dividir.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-12 | F24    | Fase nueva a pedido de Pablo (D24): el llavero personalizado se cotiza por tandas y sueltos y el cliente ve un solo renglón; el de catálogo pasa a ser un producto común. F21·5 se descarta. F16·6 vuelve a su sección: había quedado escrita dentro de F21.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2026-12-14 | F24    | Hecha. El llavero personalizado se cobra por tandas y sueltos, el PDF lo muestra en un renglón sin precio unitario y el llavero de catálogo es un producto común. "Llavero prueba" quedó con su pieza individual.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
