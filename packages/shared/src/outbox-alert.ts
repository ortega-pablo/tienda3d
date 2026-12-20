import type { OutboxStatusDto } from './types/web-catalog';

/**
 * Si el panel muestra la alerta "El sitio no está recibiendo los cambios del
 * sistema" (F11·3): hay avisos sin entregar hace más de 1 h o abandonados que
 * nadie reintentó ni descartó (F27·9).
 */
export function showsOutboxAlert(status: Pick<OutboxStatusDto, 'stuck' | 'failed'>): boolean {
  return status.stuck > 0 || status.failed > 0;
}
