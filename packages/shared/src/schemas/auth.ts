import { z } from 'zod';

/**
 * El login, en el panel y en la API (F27·10): los mismos mensajes en los dos,
 * en castellano. Antes cada uno tenía su copia, con los de zod en inglés.
 */
export const loginSchema = z.object({
  email: z.string().email('Escribí un email válido'),
  password: z.string().min(6, 'La contraseña tiene al menos 6 caracteres'),
});

export const tokenPairSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
});

export const refreshSchema = z.object({
  refreshToken: z.string(),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type TokenPair = z.infer<typeof tokenPairSchema>;

/**
 * Largo de una contraseña nueva, la que elige cada usuario o la temporal que
 * pone el admin (F26·1). Más estricto que el alta de un usuario (8), porque la
 * contraseña es el único factor del panel: 12 como mínimo (OWASP ASVS 4,
 * V2.1.1) y sin reglas de composición, así sirve una frase. El máximo deja usar
 * frases largas y corta un cuerpo enorme antes de calcular el hash.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export const newPasswordSchema = z
  .string()
  .min(
    PASSWORD_MIN_LENGTH,
    `La contraseña tiene que tener al menos ${PASSWORD_MIN_LENGTH} caracteres`,
  )
  .max(PASSWORD_MAX_LENGTH, `La contraseña puede tener hasta ${PASSWORD_MAX_LENGTH} caracteres`);

/** Cada usuario cambia la suya desde su perfil: pide la actual (F26·1, D31). */
export const changeOwnPasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Escribí tu contraseña actual').max(1024),
  newPassword: newPasswordSchema,
});

/** El admin le pone una contraseña temporal a un usuario, desde Usuarios (F26·1, D31). */
export const temporaryPasswordSchema = z.object({
  password: newPasswordSchema,
});

export type ChangeOwnPasswordInput = z.infer<typeof changeOwnPasswordSchema>;
export type TemporaryPasswordInput = z.infer<typeof temporaryPasswordSchema>;

/**
 * El motivo del 403 de la API cuando el usuario tiene una contraseña temporal:
 * hasta cambiarla no puede hacer otra cosa, y el panel lo lleva a cambiarla.
 */
export const PASSWORD_CHANGE_REQUIRED = 'PASSWORD_CHANGE_REQUIRED';
