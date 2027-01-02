import { ChannelKind } from '@prisma/client';
import { updateSchema } from './channels.controller';

describe('updateSchema de canales', () => {
  it('un PATCH sin kind no lo cambia (zod 4 aplica los default dentro de partial)', () => {
    expect(updateSchema.parse({ name: 'Feria' })).toEqual({ name: 'Feria' });
  });

  it('un PATCH con kind lo valida', () => {
    expect(updateSchema.parse({ kind: ChannelKind.CUSTOM }).kind).toBe(ChannelKind.CUSTOM);
    expect(updateSchema.safeParse({ kind: 'OTRO' }).success).toBe(false);
  });
});
