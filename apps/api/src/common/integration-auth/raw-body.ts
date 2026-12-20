import { PayloadTooLargeException } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';

/**
 * El cuerpo crudo de una llamada, para verificar su firma (F29·1). El JSON lo
 * guarda el parser de Nest (`rawBody: true` en main.ts y en los tests); lo
 * demás, como el multipart de las solicitudes, lo lee `readRawBody`.
 */
export type RawBodyRequest = IncomingMessage & { rawBody?: Buffer };

/** Si la llamada trae cuerpo (como lo decide body-parser). */
export function hasBody(req: IncomingMessage): boolean {
  const length = req.headers['content-length'];
  return req.headers['transfer-encoding'] !== undefined || (!!length && length !== '0');
}

/**
 * Lee el cuerpo entero, hasta `limit` bytes. Si se pasa, lo descarta igual hasta
 * el final para poder contestar 413.
 */
export function readRawBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = declared > limit;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) tooLarge = true;
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) reject(new PayloadTooLargeException('La llamada supera el tamaño permitido'));
      else resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
    req.on('close', () => {
      if (!req.complete) reject(new Error('La llamada se cortó antes de terminar'));
    });
  });
}
