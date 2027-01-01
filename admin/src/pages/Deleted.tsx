import { useMemo, useState } from 'react';
import { getAll, post } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import type { TrashKind } from '../components/trash';
import { PageHead, useAction, useLoad, useToast, when } from '../components/ui';

interface Deleted { id: string; kind: TrashKind; recordId: string; label: string; detail: string | null; deletedAt: string; deletedBy: string | null }
const KIND: Record<TrashKind, string> = {
  order: 'Order', appointment: 'Spa booking', booking: 'Service booking', reservation: 'Apartment reservation', product: 'Product', treatment: 'Spa treatment', therapist: 'Therapist',
  service: 'Service', vehicle: 'Car', property: 'Property', unit: 'Apartment', room: 'Room', zone: 'Delivery zone', enquiry: 'Car enquiry', quotation: 'Quotation', logistics: 'Logistics request',
};
const COLUMNS: Column<Deleted>[] = [
  { key: 'label', label: 'Item', title: true, value: (d) => `${d.label} ${d.detail ?? ''}`, cell: (d) => <><strong>{d.label}</strong>{d.detail && <div className="muted small">{d.detail}</div>}</> },
  { key: 'kind', label: 'Type', value: (d) => KIND[d.kind] },
  { key: 'by', label: 'Deleted by', value: (d) => d.deletedBy, cell: (d) => <span className="small">{d.deletedBy ?? '—'}</span> },
  { key: 'when', label: 'Deleted on', first: 'desc', value: (d) => d.deletedAt, cell: (d) => <span className="small">{when(d.deletedAt)}</span> },
];

/** Everything deleted in the dashboard. It is gone for customers and staff, and can be put back from here. */
export function DeletedPage() {
  const list = useLoad(() => getAll<Deleted>('/admin/trash'));
  const [kind, setKind] = useState('');
  const { run } = useAction();
  const toast = useToast();
  const rows = useMemo(() => list.data?.filter((d) => !kind || d.kind === kind), [list.data, kind]);
  const kinds = [...new Set((list.data ?? []).map((d) => d.kind))].sort((a, b) => KIND[a].localeCompare(KIND[b]));
  const restore = (items: Deleted[], clear?: () => void) =>
    run(async () => {
      let restored = 0;
      const skipped: { label: string; reason: string }[] = [];
      for (const k of new Set(items.map((d) => d.kind))) {
        const ids = items.filter((d) => d.kind === k).map((d) => d.recordId);
        for (let i = 0; i < ids.length; i += 500) {
          const r = await post<{ restored: number; skipped: { label: string; reason: string }[] }>('/admin/trash/restore', { kind: k, ids: ids.slice(i, i + 500) });
          restored += r.restored;
          skipped.push(...r.skipped);
        }
      }
      if (restored) toast(restored === 1 ? 'Put back' : `${restored} put back`);
      if (skipped.length) toast(`${skipped.length} could not be put back. ${skipped.slice(0, 3).map((s) => `${s.label}: ${s.reason}`).join('. ')}`, 'error');
      clear?.();
      await list.reload();
    });
  return (
    <>
      <PageHead title="Recently deleted" subtitle="Deleted items are gone from the app and every list. Put back anything deleted by mistake." />
      <DataTable
        scope={kind}
        rows={rows}
        loading={list.loading}
        error={list.error}
        columns={COLUMNS}
        id={(d) => d.id}
        name={(d) => d.label}
        noun={['item', 'items']}
        empty="Nothing has been deleted."
        initialSort={{ key: 'when', dir: 'desc' }}
        search="Search deleted items"
        filters={<select aria-label="Type" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All types</option>{kinds.map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</select>}
        exportName="nimpat-deleted"
        actions={(d) => <button className="btn sm" onClick={() => void restore([d])}>Put back</button>}
        bulk={(_, picked, clear) => <button className="btn sm" onClick={() => void restore(picked, clear)}>Put back</button>}
      />
    </>
  );
}
