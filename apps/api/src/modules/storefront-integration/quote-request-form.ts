import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { QUOTE_ATTACHMENT, type ReceivedFile } from './storefront-quote-requests.service';

/**
 * El multipart de una solicitud de personalización (F15·2): `data` (JSON) y el
 * archivo opcional en `attachment`. Se lee del cuerpo crudo que el guard ya
 * verificó con la firma (F29·1), no del stream: por eso no pasa por multer.
 */
export async function readQuoteRequestForm(
  raw: Buffer | undefined,
  contentType: string | undefined,
): Promise<{ data: string | undefined; file: ReceivedFile | null }> {
  if (!raw || !contentType?.toLowerCase().startsWith('multipart/form-data')) {
    throw new BadRequestException('Falta el campo data (JSON)');
  }
  let form: FormData;
  try {
    form = await new Response(raw, { headers: { 'content-type': contentType } }).formData();
  } catch {
    throw new BadRequestException('El multipart está mal formado');
  }

  let attachment: File | null = null;
  for (const [name, value] of form.entries()) {
    if (typeof value === 'string' || !value.name) continue;
    if (name !== 'attachment' || attachment) {
      throw new BadRequestException('Solo se acepta un archivo, en el campo attachment');
    }
    attachment = value;
  }
  if (attachment && attachment.size > QUOTE_ATTACHMENT.maxBytes) {
    throw new PayloadTooLargeException('El archivo supera los 20 MB.');
  }

  const data = form.get('data');
  return {
    data: typeof data === 'string' ? data : undefined,
    file: attachment && {
      originalname: attachment.name,
      mimetype: attachment.type || 'application/octet-stream',
      size: attachment.size,
      buffer: Buffer.from(await attachment.arrayBuffer()),
    },
  };
}
