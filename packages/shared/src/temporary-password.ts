/**
 * El alfabeto de las contraseñas temporales: sin letras ni números que se
 * confundan al dictarla (l, 1, I, O, 0).
 */
export const UNAMBIGUOUS_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Caracteres al azar de una contraseña temporal, sin contar los guiones. */
const TEMPORARY_PASSWORD_CHARS = 16;

/**
 * Una contraseña temporal al azar: 16 caracteres en grupos de 4 (unos 90
 * bits). La generan "Generar" de Usuarios (F26·1) y el comando que recupera a
 * un admin desde el servidor (F26·2). `randomBytes` tiene que ser un generador
 * criptográfico: `crypto.getRandomValues` en el navegador, `randomBytes` de
 * `node:crypto` en el servidor. Descarta los bytes que sesgarían el reparto
 * entre los caracteres.
 */
export function generateTemporaryPassword(randomBytes: (size: number) => Uint8Array): string {
  const alphabet = UNAMBIGUOUS_ALPHABET;
  const limit = 256 - (256 % alphabet.length);
  const chars: string[] = [];
  while (chars.length < TEMPORARY_PASSWORD_CHARS) {
    for (const byte of randomBytes(32)) {
      if (byte < limit && chars.length < TEMPORARY_PASSWORD_CHARS) {
        chars.push(alphabet[byte % alphabet.length]!);
      }
    }
  }
  return chars.join('').replace(/(.{4})(?=.)/g, '$1-');
}
