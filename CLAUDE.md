# tienda3d — sistema de gestión de Tienda Plastik

Cotización, costeo, stock de insumos y producción (Next.js + NestJS + Prisma + Postgres, monorepo
pnpm). Cómo se levanta en [README.md](README.md); qué hace el sistema, la arquitectura, las guías y
el plan, en [tienda-plastik-docs](https://github.com/ortega-pablo/tienda-plastik-docs).

- **Rama de trabajo**: `unificacion` es la rama por defecto mientras dure la unificación con la
  tienda online. Cada tarea entra por su PR (`feat/<id>-<slug>`).
- **Commits**: estilo convencional del repo (`feat(scope): …`, `fix(scope): …`, `docs(plan): …`).
- **Verificación local, sin GitHub Actions**: `pnpm verify` (typecheck, lint, tests
  unitarios y de integración).
- **Base**: cambios de esquema siempre por migración. No resetear una base con datos sin preguntar.
- **Permisos**: toda ruta nueva lleva `@Permissions(...)`; `route-permissions.spec.ts` lo exige.
  Un permiso nuevo llega a una base existente por migración (INSERT), no solo por el seed.

## Documentación

Toda la documentación del ecosistema vive en [tienda-plastik-docs](https://github.com/ortega-pablo/tienda-plastik-docs), clonado al lado de este
repo: el plan, la arquitectura, las guías de desarrollo y operación, las decisiones técnicas (ADR),
la lógica de negocio y los manuales. Acá quedan solo el `README.md` breve y este archivo; un
documento nuevo va a ese repo, por PR.

## Gestión del proyecto

Carpeta de gestión: ../tienda-plastik-docs/gestion/
Planes: ../tienda-plastik-docs/planes/
Tablero: ../tienda-plastik-docs/.claude/tablero.md
Documentación técnica: ../tienda-plastik-docs/tecnico/
ADR: ../tienda-plastik-docs/adr/

## El tablero

[Tienda Plastik · Unificación](https://github.com/users/ortega-pablo/projects/2) es una proyección
del plan, que vive en tienda-plastik-docs
([planes/ecosistema-tienda-online.md](https://github.com/ortega-pablo/tienda-plastik-docs/blob/main/planes/ecosistema-tienda-online.md)) junto
con el contrato del tablero (`.claude/tablero.md`): ningún documento cita números de issue, y el
trabajo nuevo entra por el plan, no como un issue suelto.

Se maneja con `/gestion:tablero`: plugin `gestion` ≥ 1.0.0
(`claude plugin marketplace add ortega-pablo/claude-plugins` y
`claude plugin install gestion@ortega-tooling`) y `gh` con el scope `project`
(`gh auth refresh -s project`).

**Reconcile**: al cerrar cada sesión de trabajo y después de mergear el PR de una tarea.

**Cada paso de una tarea se le dice a Claude**, no se hace a mano desde la web:

- «Arranco con F5·3»: la pasa a En curso, arranca el cronómetro, abre la rama y el PR en borrador
  y te asigna. Una tarea arranca cuando se empieza a definir cómo se hace: si te piden planificar o
  ejecutar una tarea que no está en curso, arrancala primero.
- «Corto, fueron dos horas»: imputa el tramo. «Retomo F5·3»: sigue donde quedó, en el mismo PR; si
  era de otra persona, se reasigna.
- «La paso a revisión»: imputa el tramo, saca el PR de borrador y la pasa a En revisión. Claude la
  mergea con la verificación local en verde; el **Hecho así** del plan va en un PR de
  tienda-plastik-docs.
