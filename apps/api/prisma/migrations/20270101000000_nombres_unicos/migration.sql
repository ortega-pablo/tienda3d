-- Dos insumos o dos proveedores no pueden llamarse igual (plan de unificación,
-- F27·19, decisión D64), para que nadie elija el equivocado. El nombre se
-- compara sin mayúsculas, con los espacios de más colapsados y sin los de las
-- puntas: «PLA  Rojo » y «pla rojo» son el mismo. Los insumos, dentro de cada
-- tipo entre los de primer nivel y dentro de su filamento entre los colores
-- (el mismo color puede estar en dos filamentos); los proveedores, entre todos.
-- Cuentan también los desactivados: el panel avisa que se pueden reactivar.
--
-- Prisma no sabe expresar índices sobre expresiones: viven solo acá (ver el
-- comentario de `Material` y `Supplier` en schema.prisma). La API busca el
-- repetido con la misma expresión (`normalizedName` de
-- src/common/prisma/name-taken.ts) para responder un 409 que nombra al otro.
--
-- Si la base ya tiene repetidos, la migración no crea nada y falla con la lista,
-- para que los dueños decidan cuál renombrar. Al escribirla, la copia del backup
-- del taller no tenía ninguno (29 insumos y 7 proveedores).
DO $$
DECLARE
  repetidos text;
BEGIN
  SELECT string_agg(grupo, E'\n' ORDER BY grupo) INTO repetidos
  FROM (
    SELECT
      CASE
        WHEN m."parentId" IS NULL THEN
          'Insumos de tipo ' || CASE m."type"
            WHEN 'FILAMENT' THEN 'Filamento'
            WHEN 'SHEET' THEN 'Hojas'
            WHEN 'PACKAGING' THEN 'Packaging'
            WHEN 'HARDWARE' THEN 'Hardware'
            ELSE 'Otro'
          END
        ELSE 'Colores del filamento «' || p."name" || '»'
      END
      || ': '
      || string_agg(
        '«' || m."name" || '»' || CASE WHEN m."isActive" THEN '' ELSE ' (desactivado)' END,
        ', ' ORDER BY m."name", m."id"
      ) AS grupo
    FROM "materials" m
    LEFT JOIN "materials" p ON p."id" = m."parentId"
    GROUP BY m."type", m."parentId", p."name",
      lower(btrim(regexp_replace(m."name", '\s+', ' ', 'g')))
    HAVING count(*) > 1

    UNION ALL

    SELECT
      'Proveedores: '
      || string_agg(
        '«' || s."name" || '»' || CASE WHEN s."isActive" THEN '' ELSE ' (desactivado)' END,
        ', ' ORDER BY s."name", s."id"
      )
    FROM "suppliers" s
    GROUP BY lower(btrim(regexp_replace(s."name", '\s+', ' ', 'g')))
    HAVING count(*) > 1
  ) g;

  IF repetidos IS NOT NULL THEN
    -- Con una migración fallida Prisma no aplica nada, tampoco la versión
    -- anterior: primero se la marca como revertida (tecnico/operacion.md).
    RAISE EXCEPTION E'Hay insumos o proveedores que se llaman igual (sin contar mayúsculas ni espacios de más):\n%\nMarcá esta migración como revertida (prisma migrate resolve --rolled-back 20270101000000_nombres_unicos), renombrá todos menos uno de cada grupo desde el panel de la versión anterior y volvé a migrar.', repetidos;
  END IF;
END
$$;

-- Un nombre por tipo entre los insumos de primer nivel y uno por filamento entre
-- sus colores. NULLS NOT DISTINCT (Postgres 15 o más; los compose usan el 16):
-- sin eso, dos insumos de primer nivel (parentId NULL) no chocarían nunca.
CREATE UNIQUE INDEX "materials_unique_normalized_name"
  ON "materials" ("type", "parentId", (lower(btrim(regexp_replace("name", '\s+', ' ', 'g')))))
  NULLS NOT DISTINCT;

-- Un nombre por proveedor.
CREATE UNIQUE INDEX "suppliers_unique_normalized_name"
  ON "suppliers" ((lower(btrim(regexp_replace("name", '\s+', ' ', 'g')))));
