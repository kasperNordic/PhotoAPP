import type { Op } from './types';

/**
 * Undo/redo over whole op lists. One commit = one user action
 * (one tap, one slider gesture, one marker drag). `preview` changes the
 * visible state without touching history (used while a finger is down).
 */
export interface History {
  past: Op[][];
  present: Op[];
  future: Op[][];
  /** ops shown while a gesture is in progress; null when idle */
  draft: Op[] | null;
}

const LIMIT = 200;

export const initHistory = (ops: Op[]): History => ({ past: [], present: ops, future: [], draft: null });
export const visible = (h: History) => h.draft ?? h.present;

export function commit(h: History, ops: Op[]): History {
  if (ops === h.present) return { ...h, draft: null };
  return { past: [...h.past, h.present].slice(-LIMIT), present: ops, future: [], draft: null };
}
export const preview = (h: History, ops: Op[]): History => ({ ...h, draft: ops });
export const cancelDraft = (h: History): History => ({ ...h, draft: null });

export function undo(h: History): History {
  if (!h.past.length) return { ...h, draft: null };
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], draft: null };
}
export function redo(h: History): History {
  if (!h.future.length) return { ...h, draft: null };
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), draft: null };
}

export const replaceOp = (ops: Op[], op: Op): Op[] => {
  const i = ops.findIndex((o) => o.id === op.id);
  return i < 0 ? [...ops, op] : ops.map((o, j) => (j === i ? op : o));
};
export const removeOp = (ops: Op[], id: string): Op[] => ops.filter((o) => o.id !== id);
