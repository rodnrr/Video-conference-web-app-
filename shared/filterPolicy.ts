import type { FilterMode } from './protocol.js';

export function outgoingVideoKind(filter: FilterMode): 'raw' | 'canvas' {
  return filter === 'clear' ? 'raw' : 'canvas';
}
