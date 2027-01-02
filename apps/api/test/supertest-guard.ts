/**
 * F29·9: en los tests de integración, supertest solo recibe un servidor ya
 * abierto en 127.0.0.1.
 *
 * Con un servidor sin abrir (o una función de Express), supertest abre un
 * puerto por pedido con `listen(0)`, que en macOS queda en `::`, y le pega a
 * 127.0.0.1 en ese número: si en IPv4 el puerto es de otro proceso (un
 * contenedor, otro `pnpm verify`), el pedido le llega a él y da 404 o 401. Acá
 * se envuelve `request()` para que ese pedido falle siempre, con un mensaje que
 * dice qué hacer: abrir la app una vez con `listenForTests(app)`
 * (test/harness.ts) o `app.listen(0, '127.0.0.1')`.
 *
 * Lo carga `setupFilesAfterEnv` de jest.integration.config.js, y
 * `supertest-guard.int-spec.ts` prueba que sigue puesto.
 */
jest.mock('supertest', () => {
  const actual = jest.requireActual<typeof import('supertest')>('supertest');
  const guarded = (...args: Parameters<typeof actual>) => {
    const [app] = args;
    if (typeof app !== 'string') {
      const address = typeof app === 'function' ? null : app.address();
      if (!address) {
        throw new Error(
          'supertest recibió un servidor sin abrir, que abre un puerto por pedido y en macOS ' +
            'puede caer en el de otro proceso (F29·9): abrí la app una vez en el beforeAll con ' +
            "listenForTests(app) de test/harness.ts o app.listen(0, '127.0.0.1').",
        );
      }
      if (typeof address === 'string' || address.address !== '127.0.0.1') {
        const where = typeof address === 'string' ? address : address.address;
        throw new Error(
          `supertest recibió un servidor abierto en ${where}, pero le pega a 127.0.0.1 ` +
            "(F29·9): abrilo con listenForTests(app) de test/harness.ts o app.listen(0, '127.0.0.1').",
        );
      }
    }
    return actual(...args);
  };
  return Object.assign(guarded, actual);
});
