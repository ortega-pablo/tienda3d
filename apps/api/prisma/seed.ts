/**
 * Seed script — initializes the database with:
 *   - Permissions catalog and base roles (admin / operator / viewer)
 *   - Admin user from SEED_ADMIN_EMAIL/SEED_ADMIN_PASSWORD env
 *   - Global parameters from cotizador_cuaderno_plastik_v2.xlsx
 *   - Bambu Lab A1 machine
 *   - Demo channels mirroring the Excel
 */

// Primero: los secretos de archivo (DATABASE_URL_FILE, SEED_ADMIN_PASSWORD_FILE…).
import '../src/common/config/load-secret-files';
import { ChannelKind, MaterialType, MaterialUnit, PrismaClient, TaxMode } from '@prisma/client';
import * as argon2 from 'argon2';
import { readSecret } from '../src/common/config/secret-files';
import { seedAdminPasswordIssue } from '../src/common/config/validate-secrets';

const prisma = new PrismaClient();

const PERMISSIONS = [
  // Parameters
  'parameter:read',
  'parameter:write',
  // Machines
  'machine:read',
  'machine:write',
  // Suppliers
  'supplier:read',
  'supplier:write',
  // Materials & stock
  'material:read',
  'material:write',
  'stock:read',
  'stock:write',
  // Products
  'product:read',
  'product:write',
  // Categories
  'category:read',
  'category:write',
  // Channels
  'channel:read',
  'channel:write',
  // Quotes
  'quote:read',
  'quote:create',
  'quote:export',
  // Production
  'production:read',
  'production:execute',
  // Customers (staff)
  'customer:read',
  'customer:write',
  // Admin
  'user:read',
  'user:manage',
  'role:manage',
  'audit:read',
] as const;

/**
 * Permisos del portal del cliente. Van al catálogo pero NO a los roles de
 * staff: los consume el rol `customer-portal`, creado por la migración
 * `20260508010000_customers`. Si vivieran en PERMISSIONS, el filtro
 * `endsWith(':read')` le daría `portal:catalog:read` al rol viewer.
 */
const PORTAL_PERMISSIONS = [
  'portal:catalog:read',
  'portal:order:create',
  'portal:profile:edit',
] as const;

/**
 * Permisos de la tienda online (plan de unificación, F4·1). Solo para el rol
 * admin: viven aparte de PERMISSIONS para que el filtro `endsWith(':read')` no
 * le dé `ecommerce:read` al viewer ni el operador los herede. Llegan a las
 * bases existentes por las migraciones `20261027000000_ecommerce_permissions` y
 * `20261029080000_medios_de_pago` (`ecommerce:payments`, F22·2).
 */
const ECOMMERCE_PERMISSIONS = [
  'ecommerce:read',
  'ecommerce:write',
  'ecommerce:orders',
  'ecommerce:settings',
  'ecommerce:payments',
] as const;

/**
 * Permisos del panel que son solo del admin. Viven fuera de PERMISSIONS por lo
 * mismo que los de la tienda: el filtro `endsWith(':read')` se los daría al
 * viewer, y el operador recibe todo lo de PERMISSIONS que no tenga excluido.
 * Llegan a las bases existentes por migración, con su descripción.
 *
 * - F25·2 (D26, `20261218020000_costos_y_margenes`): ver costos y márgenes, el
 *   desglose de cada cotización y el markup y la ganancia del catálogo de un
 *   cliente.
 * - F25·3 (D27, `20261218030000_precios_sin_factura`): ver precios sin factura,
 *   cotizar con Efectivo y ver sus precios. Hasta acá vivía en PERMISSIONS y el
 *   de solo lectura lo recibía por terminar en `:read`; la migración se lo sacó.
 * - F25·4 (D28, `20261219010000_catalogo_en_la_tienda`): habilitar el catálogo
 *   en la tienda, la casilla "Catálogo en la tienda" de la ficha de un cliente.
 *   Es el `customer:portal:manage` del portal viejo; vivía en PERMISSIONS con
 *   una excepción para que el operador no lo recibiera.
 */
const ADMIN_ONLY_PERMISSIONS = [
  'pricing:margins:read',
  'pricing:no-invoice:read',
  'customer:portal:manage',
] as const;

/**
 * Permisos que los roles de sistema dejaron de tener: el seed no se los da. Las
 * bases existentes los perdieron una sola vez, por migración; el seed nunca
 * saca permisos, así que si un admin se los vuelve a dar desde Roles, quedan.
 *
 * - F25·1 (D25, `20261218010000_administracion_solo_admin`): usuarios, roles,
 *   auditoría e integraciones quedan para el admin. El de solo lectura tampoco
 *   ve Parámetros; el operador conserva `parameter:read` porque el cotizador de
 *   llaveros y los canales leen la configuración con él.
 */
const REVOKED_PERMS = {
  operator: ['user:read', 'audit:read'],
  viewer: ['user:read', 'audit:read', 'parameter:read'],
} as const satisfies Record<'operator' | 'viewer', readonly (typeof PERMISSIONS)[number][]>;

const isRevoked = (role: keyof typeof REVOKED_PERMS, key: string) =>
  (REVOKED_PERMS[role] as readonly string[]).includes(key);

const VIEWER_PERMS = PERMISSIONS.filter((p) => p.endsWith(':read') && !isRevoked('viewer', p));
const OPERATOR_PERMS = PERMISSIONS.filter(
  (p) =>
    !['parameter:write', 'user:manage', 'role:manage'].includes(p) && !isRevoked('operator', p),
);

async function seedPermissions() {
  for (const key of [
    ...PERMISSIONS,
    ...PORTAL_PERMISSIONS,
    ...ECOMMERCE_PERMISSIONS,
    ...ADMIN_ONLY_PERMISSIONS,
  ]) {
    await prisma.permission.upsert({
      where: { key },
      update: {},
      create: { key, description: key },
    });
  }
}

async function seedRoles() {
  const all = await prisma.permission.findMany();
  const byKey = new Map(all.map((p) => [p.key, p.id]));

  const ensureRole = async (
    name: string,
    description: string,
    permissionKeys: readonly string[],
  ) => {
    const role = await prisma.role.upsert({
      where: { name },
      update: { description, isSystem: true },
      create: { name, description, isSystem: true },
    });
    // Reconciliación NO destructiva: sólo agrega lo que falta.
    //
    // El borrado ciego (`deleteMany` + `createMany`) que había acá borraba dos
    // cosas que el seed no conoce: los permisos que agregaron migraciones
    // posteriores (customer:*) y los ajustes que un admin haya hecho desde
    // Admin > Roles. Correr el seed sobre una base existente dejaba a admin,
    // operator y viewer sin acceso al módulo de clientes.
    //
    // Lo que un rol de sistema deja de tener sale de su lista (REVOKED_PERMS)
    // y se le saca una sola vez, por migración: el seed nunca borra permisos.
    await prisma.rolePermission.createMany({
      data: permissionKeys
        .map((k) => byKey.get(k))
        .filter((id): id is string => Boolean(id))
        .map((permissionId) => ({ roleId: role.id, permissionId })),
      skipDuplicates: true,
    });
    return role;
  };

  const admin = await ensureRole('admin', 'Acceso total al sistema', [
    ...PERMISSIONS,
    ...ECOMMERCE_PERMISSIONS,
    ...ADMIN_ONLY_PERMISSIONS,
  ]);
  const operator = await ensureRole(
    'operator',
    'Operación diaria sin tocar usuarios ni parámetros sensibles',
    OPERATOR_PERMS,
  );
  const viewer = await ensureRole('viewer', 'Solo lectura', VIEWER_PERMS);

  return { admin, operator, viewer };
}

async function seedAdminUser(roleId: string) {
  const email = process.env.SEED_ADMIN_EMAIL ?? 'admin@plastik.local';
  const configured = readSecret('SEED_ADMIN_PASSWORD');
  if (process.env.NODE_ENV === 'production') {
    const issue = seedAdminPasswordIssue(configured);
    if (issue) throw new Error(`No se crea el admin inicial en producción: ${issue}.`);
  }
  // En desarrollo se tolera la clave de ejemplo para el primer arranque.
  const password = configured ?? 'admin123';
  const passwordHash = await argon2.hash(password);
  await prisma.user.upsert({
    where: { email },
    update: { roleId, isActive: true },
    create: {
      email,
      name: 'Administrador',
      passwordHash,
      isActive: true,
      roleId,
    },
  });
  // La contraseña NO se imprime: en producción el stdout del seed va derecho a
  // los logs del contenedor.
  console.log(`✔ Admin user → ${email}`);
}

async function seedGlobalParams() {
  // Values come straight from the Excel "Parámetros" sheet.
  const params: Array<[string, string, string]> = [
    ['kwh_cost', '303.98', 'Costo del kWh con todos los impuestos (ARS)'],
    ['labor_hour_cost', '5000', 'Valor hora de mano de obra (ARS)'],
    ['design_hour_cost', '0', 'Valor hora de diseño 3D (ARS) — surcharge plano por línea ADHOC'],
    [
      'keychain_batch_size',
      '5',
      'Tamaño del batch de llaveros — los inputs de la cotización son totales para esta cantidad',
    ],
    [
      'adhoc_default_markup_pct',
      '60',
      'Markup default (%) para cotizaciones a medida sin producto ni tier de keychain. Cliente SPECIAL con customMarkupPct lo pisa.',
    ],
    ['contingency_pct', '5', 'Contingencia aplicada al costo de producción (%)'],
    ['reinvestment_pct', '10', 'Reinversión aplicada al costo de producción (%)'],
    ['unified_regime_pct', '4', 'Régimen unificado Mendoza (%) — modelo simple'],
    ['direct_sale_commission_pct', '6.5', 'Comisión global del canal Venta Directa (%)'],
    [
      'price_rounding_step',
      '50',
      'Paso de redondeo de los precios finales de venta (ARS). Los precios al cliente se redondean hacia arriba a este múltiplo. 0 = sin redondeo.',
    ],
    ['currency', 'ARS', 'Moneda principal del sistema'],
  ];
  // OJO: `update` NO toca `value`. Estos son valores INICIALES, no la fuente de
  // verdad: el taller los ajusta desde /parametros y el README documenta correr
  // el seed sobre una base existente. Con `update: { value }` una re-corrida
  // reseteaba todo lo ajustado — p.ej. design_hour_cost de 7500 a 0, dejando
  // todos los cargos de diseño en cero sin ningún aviso.
  // La descripción sí se actualiza: es documentación, no configuración.
  for (const [key, value, description] of params) {
    await prisma.globalParam.upsert({
      where: { key },
      update: { description },
      create: { key, value, description },
    });
  }
}

async function seedMachine() {
  const existing = await prisma.machine.findFirst({ where: { isActive: true } });
  if (existing) return;
  await prisma.machine.create({
    data: {
      name: 'Bambu Lab A1',
      isActive: true,
      acquisitionCost: 1_400_000,
      residualValue: 350_000,
      usefulLifeHours: 6_000,
      powerW: 260,
      annualMaintenance: 80_000,
      annualUsageHours: 2_000,
    },
  });
}

async function seedChannels() {
  // System channels (typed). Mayorista is removed as a channel — tiers per
  // product cover wholesale-style scales within any enabled channel.
  const systemChannels: Array<{
    name: string;
    slug: string;
    icon: string;
    sortOrder: number;
    kind: ChannelKind;
    commissionPct: number;
    unifiedRegimePct: number;
    withInvoiceDefault?: boolean;
  }> = [
    {
      name: 'Venta Directa',
      slug: 'directa',
      icon: '💬',
      sortOrder: 1,
      kind: ChannelKind.DIRECT_SALE,
      commissionPct: 6.5, // unused — DIRECT_SALE pulls from direct_sale_commission_pct global
      unifiedRegimePct: 4,
    },
    {
      name: 'MercadoLibre',
      slug: 'mercadolibre',
      icon: '🛒',
      sortOrder: 2,
      kind: ChannelKind.MARKETPLACE,
      commissionPct: 0, // unused — MELI commission is required per product
      unifiedRegimePct: 4,
      withInvoiceDefault: true,
    },
    {
      name: 'Efectivo',
      slug: 'efectivo',
      icon: '💵',
      sortOrder: 3,
      kind: ChannelKind.CASH,
      commissionPct: 0,
      unifiedRegimePct: 4, // CASH applies regime by default; admin can toggle "sin factura"
    },
  ];
  // Como con los parámetros: `update` solo asegura lo estructural (lo que el
  // panel no deja cambiar en un canal de sistema). Nombre, comisiones,
  // impuestos y activo son del taller: el ecosistema corre el seed en cada
  // arranque, y pisarlos renombraba "Contado S/F" a "Efectivo".
  for (const c of systemChannels) {
    await prisma.channel.upsert({
      where: { slug: c.slug },
      update: { isSystem: true, kind: c.kind },
      create: { ...c, isSystem: true, taxMode: TaxMode.SIMPLE },
    });
  }

  // Soft-deactivate the legacy "Mayorista" channel without deleting it so
  // historical quotes that reference it stay readable. Una sola vez: si
  // después alguien lo reactiva, queda reactivado.
  await prisma.channel.updateMany({
    where: { slug: 'mayorista', isSystem: true },
    data: { isActive: false, isSystem: false, kind: ChannelKind.CUSTOM },
  });
}

async function seedDemoMaterials() {
  // Filament parent: holds price (via SupplierMaterial), unit, density, waste.
  // Children hold per-color stock. Excel reference price: Parámetros!C6 = 28234.
  const plaParent = await prisma.material.upsert({
    where: { sku: 'PLA-GENERICO' },
    update: {},
    create: {
      name: 'PLA Genérico',
      sku: 'PLA-GENERICO',
      type: MaterialType.FILAMENT,
      unit: MaterialUnit.KG,
      brand: 'Genérico',
      densityGCm3: 1.24,
      wastePct: 5,
      currentStock: 0,
      minStock: 0,
      lowStockAlert: false,
    },
  });

  // Single child variant so the seed system has a usable color out of the box.
  const plaWhite = await prisma.material.upsert({
    where: { sku: 'PLA-WHITE-GENERIC' },
    update: {},
    create: {
      name: 'PLA Genérico · Blanco',
      sku: 'PLA-WHITE-GENERIC',
      type: MaterialType.FILAMENT,
      unit: MaterialUnit.KG,
      brand: 'Genérico',
      color: 'Blanco',
      colorHex: '#FFFFFF',
      densityGCm3: 1.24,
      wastePct: 5,
      currentStock: 0,
      minStock: 1,
      parentId: plaParent.id,
    },
  });

  // Sheets reference price (Parámetros!C7 = 17844 / resma 500)
  const sheets = await prisma.material.upsert({
    where: { sku: 'A5-RESMA-500' },
    update: {},
    create: {
      name: 'Hojas A5 (unidad)',
      sku: 'A5-RESMA-500',
      type: MaterialType.SHEET,
      unit: MaterialUnit.UNIT,
      wastePct: 0,
      currentStock: 0,
    },
  });

  return { pla: plaParent, plaChild: plaWhite, sheets };
}

async function seedDemoSupplierPrices(materials: { pla: { id: string }; sheets: { id: string } }) {
  // Demo supplier so the prices below have a counterparty.
  const supplier = await prisma.supplier.upsert({
    where: { id: 'demo-supplier' },
    update: {},
    create: {
      id: 'demo-supplier',
      name: 'Proveedor demo',
      contact: 'Demo',
      isActive: true,
    },
  });

  const ensureCurrentPrice = async (materialId: string, price: number): Promise<void> => {
    const existing = await prisma.supplierMaterial.findFirst({
      where: { materialId, isCurrent: true },
    });
    if (existing) return;
    await prisma.supplierMaterial.create({
      data: {
        materialId,
        supplierId: supplier.id,
        price,
        currency: 'ARS',
        isCurrent: true,
        notes: 'Cargado por seed (referencia Excel)',
      },
    });
  };

  // PLA: $28234 / kg (Excel Parámetros!C6)
  await ensureCurrentPrice(materials.pla.id, 28_234);
  // Sheets: $17844 / resma de 500 → $/hoja = 17844/500 = 35.688
  await ensureCurrentPrice(materials.sheets.id, 17_844 / 500);
}

async function seedKeychainDefaults() {
  // Singleton: una sola fila con id estable. El admin completa los valores
  // desde /parametros/llaveros — acá solo garantizamos que la fila existe.
  await prisma.keychainDefaults.upsert({
    where: { id: 'keychain_defaults_singleton' },
    update: {},
    create: {
      id: 'keychain_defaults_singleton',
      pieceName: 'Llavero',
      pieceGrams: 0,
      piecePrintMinutes: 0,
      assemblyMinutes: 0,
      managementMinutes: 0,
    },
  });
}

async function seedUnsortedCategory() {
  // Categoría parking lot para productos sin clasificar. La migración la
  // crea con id estable `cat_unsorted` para que productos huérfanos puedan
  // sobrevivir el cambio a `categoryId NOT NULL`. Este upsert garantiza
  // que también existe en setups limpios (sin migración previa).
  await prisma.category.upsert({
    where: { slug: 'sin-clasificar' },
    update: {},
    create: {
      id: 'cat_unsorted',
      name: 'Sin clasificar',
      slug: 'sin-clasificar',
      isActive: true,
      sortOrder: 9999,
      baseMarkupPct: 100,
    },
  });
}

async function seedDemoProduct(materials: { pla: { id: string }; sheets: { id: string } }) {
  let product = await prisma.product.findFirst({ where: { sku: 'CDR-A5-8D' } });

  if (!product) {
    product = await prisma.product.create({
      data: {
        sku: 'CDR-A5-8D',
        name: 'Cuaderno A5 — 8 discos',
        description: 'Modelo base del Excel cotizador (referencia para validación de costos).',
        isActive: true,
        marketingMonthly: 15_000,
        estimatedUnitsMonth: 20,
        assemblyMinutes: 45,
        managementMinutes: 15,
        // Demo product entra en "sin-clasificar". El admin lo reclasifica
        // después de cargar las categorías reales.
        categoryId: 'cat_unsorted',
        pieces: {
          create: [
            {
              name: 'Tapa delantera',
              grams: 60,
              printMinutes: 150,
              defaultFilamentId: materials.pla.id,
              sortOrder: 0,
            },
            {
              name: 'Tapa trasera',
              grams: 60,
              printMinutes: 150,
              defaultFilamentId: materials.pla.id,
              sortOrder: 1,
            },
            {
              name: 'Discos (8 unid.)',
              grams: 15,
              printMinutes: 75,
              defaultFilamentId: materials.pla.id,
              sortOrder: 2,
            },
          ],
        },
        materials: { create: [{ materialId: materials.sheets.id, quantity: 80 }] },
      },
    });
  }

  // Wire system channels (Directa + Efectivo) by default. MELI is opt-in.
  const systemChannels = await prisma.channel.findMany({
    where: { slug: { in: ['directa', 'efectivo'] } },
  });
  for (const channel of systemChannels) {
    await prisma.productChannel.upsert({
      where: { productId_channelId: { productId: product.id, channelId: channel.id } },
      update: {},
      create: { productId: product.id, channelId: channel.id, isEnabled: true },
    });
  }
}

async function seedKeychainScaleTiers() {
  // Grilla global de los llaveros personalizados (cotizador de llaveros).
  // Estructura inmutable (5 filas) y CONTIGUA (sin huecos).
  // Solo el markupPct se edita después desde /parametros. Ids fijos para que
  // el upsert sea idempotente entre re-seeds y la migración inicial.
  const rows: Array<{
    id: string;
    minQty: number;
    maxQty: number | null;
    markupPct: number;
    sortOrder: number;
  }> = [
    { id: 'kst_1_4', minQty: 1, maxQty: 4, markupPct: 100, sortOrder: 1 },
    { id: 'kst_5_24', minQty: 5, maxQty: 24, markupPct: 80, sortOrder: 2 },
    { id: 'kst_25_49', minQty: 25, maxQty: 49, markupPct: 60, sortOrder: 3 },
    { id: 'kst_50_99', minQty: 50, maxQty: 99, markupPct: 50, sortOrder: 4 },
    { id: 'kst_100_up', minQty: 100, maxQty: null, markupPct: 35, sortOrder: 5 },
  ];
  for (const row of rows) {
    await prisma.keychainScaleTier.upsert({
      where: { minQty: row.minQty },
      update: {},
      create: row,
    });
  }
}

async function main() {
  console.log('▶ Seeding database…');
  await seedPermissions();
  console.log('✔ Permissions');
  const roles = await seedRoles();
  console.log('✔ Roles');
  await seedAdminUser(roles.admin.id);
  await seedGlobalParams();
  console.log('✔ Global parameters (from Excel)');
  await seedKeychainScaleTiers();
  console.log('✔ Keychain scale tiers (1-4 / 5-24 / 25-49 / 50-99 / 100+)');
  await seedKeychainDefaults();
  console.log('✔ Keychain defaults singleton');
  await seedUnsortedCategory();
  console.log('✔ "Sin clasificar" category (parking lot)');
  await seedMachine();
  console.log('✔ Machine (Bambu Lab A1)');
  await seedChannels();
  console.log('✔ Channels (Directa / MELI / Efectivo) + Mayorista deactivated');
  // Los datos de demo son para una base nueva. En la del taller agregarían un
  // producto, un proveedor y precios que nadie cargó.
  if ((await prisma.product.count()) === 0) {
    const materials = await seedDemoMaterials();
    console.log('✔ Demo materials');
    await seedDemoSupplierPrices(materials);
    console.log('✔ Demo supplier prices');
    await seedDemoProduct(materials);
    console.log('✔ Demo product (Cuaderno A5)');
  } else {
    console.log('… Demo data skipped (la base ya tiene productos)');
  }
  console.log('✅ Seed complete');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
