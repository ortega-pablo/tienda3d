/**
 * F27·6: el piso de escala es del trato mayorista. Un cliente que pasa a
 * consignación, especial o estándar conserva sus categorías, pero el piso que
 * tenía de mayorista deja de valer en sus precios; si vuelve a ser mayorista,
 * vuelve a valer.
 */
import { CustomerSource, CustomerType } from '@prisma/client';
import type { PrismaService } from '@/common/prisma/prisma.service';
import {
  CustomersService,
  hasWholesaleTerms,
  type CustomerCategoryCommitmentDto,
  type CustomerWithRelations,
} from './customers.service';

const CATEGORY = 'cat-lamparas';
const PRODUCT = 'prod-lampara';

function service() {
  const prisma = {
    product: {
      findUnique: jest.fn(async () => ({
        id: PRODUCT,
        categoryId: CATEGORY,
        category: { parentId: null },
      })),
    },
  };
  return new CustomersService(prisma as unknown as PrismaService);
}

function customer(
  type: CustomerType,
  commitment: Partial<CustomerCategoryCommitmentDto> = {},
): CustomerWithRelations {
  return {
    id: 'cliente',
    name: 'Regalería Sur',
    type,
    source: CustomerSource.SYSTEM,
    webAccountLinked: false,
    email: null,
    phone: null,
    taxId: null,
    isActive: true,
    hasPortalAccess: false,
    skipChannelCommission: false,
    skipMarketing: false,
    skipRegime: false,
    skipReinvestment: false,
    categoryCommitments: [
      {
        id: 'compromiso',
        customerId: 'cliente',
        categoryId: CATEGORY,
        categoryName: 'Lámparas',
        categoryParentId: null,
        minTierQty: 10,
        monthlyCommitmentQty: 20,
        isWholesaleSuspended: false,
        suspensionReason: null,
        suspendedAt: null,
        ...commitment,
      },
    ],
    productOverrides: [],
  };
}

const floorOf = async (c: CustomerWithRelations) =>
  (await service().resolveProductProfile(c.id, PRODUCT, c)).minTierQty;

describe('hasWholesaleTerms', () => {
  it('solo el mayorista tiene piso, compromiso y suspensión', () => {
    expect(hasWholesaleTerms(CustomerType.WHOLESALE)).toBe(true);
    expect(hasWholesaleTerms(CustomerType.CONSIGNMENT)).toBe(false);
    expect(hasWholesaleTerms(CustomerType.SPECIAL)).toBe(false);
    expect(hasWholesaleTerms(CustomerType.STANDARD)).toBe(false);
  });
});

describe('El piso de escala de un cliente (F27·6)', () => {
  it('el mayorista lo tiene en las categorías asociadas', async () => {
    expect(await floorOf(customer(CustomerType.WHOLESALE))).toBe(10);
  });

  it('el mayorista suspendido no lo tiene', async () => {
    expect(
      await floorOf(customer(CustomerType.WHOLESALE, { isWholesaleSuspended: true })),
    ).toBeUndefined();
  });

  it.each([CustomerType.CONSIGNMENT, CustomerType.SPECIAL, CustomerType.STANDARD])(
    'un mayorista que pasa a %s no conserva el piso que tenía',
    async (type) => {
      // La categoría quedó guardada con el piso de cuando era mayorista.
      expect(await floorOf(customer(type))).toBeUndefined();
    },
  );
});
