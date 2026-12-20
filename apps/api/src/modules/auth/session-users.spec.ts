import type { PrismaService } from '@/common/prisma/prisma.service';
import { SESSION_USERS_TTL_MS, SessionUsers, type SessionUser } from './session-users';

const ANA: SessionUser = {
  id: 'u-ana',
  email: 'ana@plastik.local',
  name: 'Ana',
  role: 'operator',
  permissions: ['customer:read', 'quote:create'],
  mustChangePassword: false,
  sessionVersion: 0,
};

/** Una lectura que se resuelve cuando lo dice el test. */
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('SessionUsers: el usuario de cada pedido, leído de la base (F25·6)', () => {
  let queryRaw: jest.Mock;
  let users: SessionUsers;

  beforeEach(() => {
    jest.useFakeTimers();
    queryRaw = jest.fn().mockResolvedValue([ANA]);
    users = new SessionUsers({ $queryRaw: queryRaw } as unknown as PrismaService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('lee el usuario con una sola consulta, por su id', async () => {
    expect(await users.get('u-ana')).toEqual(ANA);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    // Consulta con parámetros: el id no se pega en el SQL.
    const [sql, ...values] = queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    expect(values).toEqual(['u-ana']);
    expect(sql.join('?')).toContain('"isActive"');
  });

  it('un usuario desactivado o que no existe da null', async () => {
    queryRaw.mockResolvedValue([]);
    expect(await users.get('u-ana')).toBeNull();
  });

  it('dentro de los pocos segundos no vuelve a la base', async () => {
    await users.get('u-ana');
    jest.advanceTimersByTime(SESSION_USERS_TTL_MS - 1);
    await users.get('u-ana');
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('pasados los pocos segundos vuelve a leer: cubre lo que se cambia por fuera de la API', async () => {
    await users.get('u-ana');
    queryRaw.mockResolvedValue([{ ...ANA, permissions: ['customer:read'] }]);
    jest.advanceTimersByTime(SESSION_USERS_TTL_MS);
    expect((await users.get('u-ana'))?.permissions).toEqual(['customer:read']);
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it('los pedidos simultáneos del mismo usuario comparten la lectura', async () => {
    const results = await Promise.all([users.get('u-ana'), users.get('u-ana'), users.get('u-ana')]);
    expect(results).toEqual([ANA, ANA, ANA]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('cada usuario se lee por separado', async () => {
    await users.get('u-ana');
    await users.get('u-beto');
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it('clear() hace que el pedido siguiente vuelva a la base', async () => {
    await users.get('u-ana');
    queryRaw.mockResolvedValue([]);
    users.clear();
    expect(await users.get('u-ana')).toBeNull();
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it('una lectura en curso cuando llega clear() no queda guardada', async () => {
    const before = pending<SessionUser[]>();
    queryRaw.mockReturnValueOnce(before.promise);
    const first = users.get('u-ana');

    // Mientras se leía, un admin lo desactivó.
    users.clear();
    queryRaw.mockResolvedValue([]);
    before.resolve([ANA]);
    expect(await first).toEqual(ANA);

    expect(await users.get('u-ana')).toBeNull();
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it('un error de la base no se guarda: el pedido siguiente vuelve a probar', async () => {
    queryRaw.mockRejectedValueOnce(new Error('sin conexión'));
    await expect(users.get('u-ana')).rejects.toThrow('sin conexión');
    expect(await users.get('u-ana')).toEqual(ANA);
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });
});
