import { randomBytes } from 'node:crypto';
import {
  UNAMBIGUOUS_ALPHABET,
  generateTemporaryPassword,
  newPasswordSchema,
} from '@tienda3d/shared';

/**
 * F26·2: `generateTemporaryPassword` vive en `@tienda3d/shared` porque la usan
 * "Generar" de Usuarios y el comando que recupera a un admin desde el
 * servidor, y el panel no tiene runner de tests: se prueba acá.
 */
describe('generateTemporaryPassword', () => {
  const FORMAT = new RegExp(`^[${UNAMBIGUOUS_ALPHABET}]{4}(-[${UNAMBIGUOUS_ALPHABET}]{4}){3}$`);

  it('da 16 caracteres del alfabeto en grupos de 4, que cumplen las reglas de una nueva', () => {
    const password = generateTemporaryPassword(randomBytes);
    expect(password).toMatch(FORMAT);
    expect(newPasswordSchema.safeParse(password).success).toBe(true);
  });

  it('no usa caracteres que se confunden al dictarla', () => {
    expect(UNAMBIGUOUS_ALPHABET).not.toMatch(/[lI1O0]/);
    const all = Array.from({ length: 200 }, () => generateTemporaryPassword(randomBytes)).join('');
    expect(all).not.toMatch(/[lI1O0]/);
  });

  it('sale del generador que recibe y descarta los bytes que sesgarían el reparto', () => {
    // 54 caracteres: del 216 al 255 se descartan, le darían una chance de más a los primeros 40.
    const limit = 256 - (256 % UNAMBIGUOUS_ALPHABET.length);
    const sizes: number[] = [];
    const source = (size: number) => {
      sizes.push(size);
      // Primera tanda: todos descartables; segunda: el índice de cada carácter.
      return Uint8Array.from({ length: size }, (_, i) =>
        sizes.length === 1 ? limit + (i % 40) : i,
      );
    };

    expect(generateTemporaryPassword(source)).toBe(
      [0, 4, 8, 12].map((start) => UNAMBIGUOUS_ALPHABET.slice(start, start + 4)).join('-'),
    );
    expect(sizes).toEqual([32, 32]);
  });

  it('dos seguidas no se repiten', () => {
    const passwords = new Set(
      Array.from({ length: 50 }, () => generateTemporaryPassword(randomBytes)),
    );
    expect(passwords.size).toBe(50);
  });
});
