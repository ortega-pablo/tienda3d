# tienda3d — sistema de gestión de Tienda Plastik

Sistema de gestión de Tienda Plastik: cotización, costeo, precios, catálogo de la tienda online,
clientes, stock y producción. Monorepo pnpm con la API (NestJS + Prisma), el panel (Next.js) y
Postgres.

## Cómo se levanta

Con la tienda online, en el ecosistema: `make dev` desde
[tienda-plastik-infra](https://github.com/ortega-pablo/tienda-plastik-infra), y el panel queda en
<http://sistema.localhost>.

Solo, desde este repo:

```sh
cp .env.example .env                                # cambiar POSTGRES_PASSWORD (también en DATABASE_URL), API_JWT_SECRET y API_REFRESH_SECRET
docker compose up --build                           # base, migraciones, API y panel
docker compose run --rm -e RUN_SEED=true migrate    # solo la primera vez: datos iniciales y admin
```

Panel en <http://localhost:3000> y API en <http://localhost:3001/api/health>.

## Antes de mergear

`pnpm verify` en verde: typecheck, lint, tests unitarios y de integración (levanta un Postgres
efímero en Docker). Sin GitHub Actions; los hooks de git se instalan solos con `pnpm install`.

## Documentación

Todo está en [tienda-plastik-docs](https://github.com/ortega-pablo/tienda-plastik-docs):

- [Guía de desarrollo](https://github.com/ortega-pablo/tienda-plastik-docs/blob/main/tecnico/desarrollo.md): requisitos, scripts, variables, pruebas, migraciones y convenciones.
- [Operación](https://github.com/ortega-pablo/tienda-plastik-docs/blob/main/tecnico/operacion.md): backups, secretos, diagnóstico y volver atrás.
- [Arquitectura](https://github.com/ortega-pablo/tienda-plastik-docs/blob/main/tecnico/arquitectura.md): componentes, permisos e integraciones.
- [Plan de la unificación](https://github.com/ortega-pablo/tienda-plastik-docs/blob/main/planes/ecosistema-tienda-online.md).
