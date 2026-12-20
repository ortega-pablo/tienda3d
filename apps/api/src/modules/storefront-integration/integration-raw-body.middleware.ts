import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { Response } from 'express';
import { hasBody, readRawBody, type RawBodyRequest } from '@/common/integration-auth/raw-body';
import { QUOTE_ATTACHMENT } from './storefront-quote-requests.service';

/** Una solicitud con su adjunto de 20 MB, más el JSON y los separadores del multipart. */
export const MAX_RAW_BODY_BYTES = QUOTE_ATTACHMENT.maxBytes + 1024 * 1024;

/**
 * Guarda el cuerpo crudo de lo que el parser de JSON no leyó (el multipart de las
 * solicitudes), para que el guard verifique la firma sobre esos bytes (F29·1).
 * Corre antes que los guards; el controller lee el multipart de `rawBody`.
 */
@Injectable()
export class IntegrationRawBodyMiddleware implements NestMiddleware {
  async use(req: RawBodyRequest, _res: Response, next: () => void): Promise<void> {
    if (req.rawBody === undefined && !req.readableEnded && hasBody(req)) {
      req.rawBody = await readRawBody(req, MAX_RAW_BODY_BYTES);
    }
    next();
  }
}
