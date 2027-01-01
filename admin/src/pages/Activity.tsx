import { useState } from 'react';
import { get } from '../api';
import { DataTable, type Column, useServerList } from '../components/DataTable';
import { PageHead, Tabs, useLoad, when } from '../components/ui';

const FILTERS = [
  { value: '', label: 'Everything' },
  { value: 'product', label: 'Products' },
  { value: 'variant', label: 'Prices' },
  { value: 'payment', label: 'Payments' },
  { value: 'order', label: 'Orders' },
  { value: 'staff', label: 'Staff' },
  { value: 'auth.', label: 'Sign-ins' },
  { value: 'trash.', label: 'Deleted' },
];
const readable = (s: string) => s.replace(/[._]/g, ' ');

const PAGE = 50;
const details = (a: any) => (a.changes ? JSON.stringify(a.changes).slice(0, 180) : a.entityId ?? '');
const who = (a: any) => a.actor?.email ?? (a.actorId ? 'Former staff' : 'System');
const COLUMNS: Column<any>[] = [
  { key: 'when', label: 'When', first: 'desc', value: (a) => a.createdAt, cell: (a) => <span className="small">{when(a.createdAt)}</span> },
  { key: 'who', label: 'Who', value: who, cell: (a) => <span className="small">{who(a)}</span> },
  { key: 'what', label: 'What', title: true, value: (a) => readable(a.action), cell: (a) => <strong>{readable(a.action)}</strong> },
  { key: 'details', label: 'Details', sortable: false, value: details, cell: (a) => <span className="small muted details">{details(a)}</span> },
];

/** The permanent record of who did what. It can be read, never edited. */
export function ActivityPage() {
  const [action, setAction] = useState('');
  const list = useServerList({ key: 'when', dir: 'desc' });
  const log = useLoad(() => get<{ data: any[]; meta: { total: number; totalPages: number } }>(`/admin/audit-logs?pageSize=${PAGE}&${list.query}${action ? `&action=${encodeURIComponent(action)}` : ''}`), [action, list.query]);
  const server = list.bind(log.data?.meta, PAGE);
  return (
    <>
      <PageHead title="Activity log" subtitle="Who did what, and when. This record cannot be edited." />
      <div className="toolbar"><Tabs value={action} onChange={(v) => { setAction(v); list.setPage(1); }} options={FILTERS} /></div>
      <DataTable scope={action} rows={log.data?.data} loading={log.loading} error={log.error} columns={COLUMNS} id={(a) => a.id} name={(a) => readable(a.action)} noun={['entry', 'entries']} empty="Nothing recorded here yet." exportName="nimpat-activity" server={{ ...server, search: undefined, onSearch: undefined }} select={false} hideExport />
    </>
  );
}
