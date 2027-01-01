import { useCallback } from 'react';
import { post } from '../api';
import { useToast } from './ui';

export type TrashKind = 'order' | 'appointment' | 'booking' | 'reservation' | 'product' | 'treatment' | 'therapist' | 'service' | 'vehicle' | 'property' | 'unit' | 'room' | 'zone' | 'enquiry' | 'quotation' | 'logistics';
export interface TrashResult { deleted: number; ids: string[]; skipped: { label: string; reason: string }[]; notFound: number }

/** Deletes at once and offers Undo. Everything deleted can also be put back from "Recently deleted". */
export function useTrash(kind: TrashKind, reload: () => Promise<unknown> | void) {
  const toast = useToast();
  return useCallback(async (ids: string[], what: string, send?: boolean | (() => Promise<TrashResult>)) => {
    try {
      const r: TrashResult = { deleted: 0, ids: [], skipped: [], notFound: 0 };
      const add = (x: TrashResult) => { r.deleted += x.deleted; r.ids.push(...x.ids); r.skipped.push(...x.skipped); r.notFound += x.notFound; };
      if (typeof send === 'function') add(await send());
      else for (let i = 0; i < ids.length; i += 500) add(await post<TrashResult>('/admin/trash/delete', { kind, ids: ids.slice(i, i + 500) }));
      const undo = async () => {
        try {
          for (let i = 0; i < r.ids.length; i += 500) await post('/admin/trash/restore', { kind, ids: r.ids.slice(i, i + 500) });
          toast('Put back');
        } catch (e) {
          toast((e as Error).message, 'error');
        }
        await reload();
      };
      if (r.deleted) toast(`${r.skipped.length ? r.deleted.toLocaleString('en-NG') : what} deleted`, 'ok', { label: 'Undo', run: () => void undo() });
      if (r.skipped.length) toast(`${r.skipped.length} not deleted. ${r.skipped.slice(0, 3).map((s) => `${s.label}: ${s.reason}`).join('. ')}`, 'error');
      if (!r.deleted && !r.skipped.length) toast('Already deleted');
      await reload();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }, [kind, reload, toast]);
}
