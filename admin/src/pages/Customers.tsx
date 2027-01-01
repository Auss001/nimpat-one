import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { contactPhone, downloadFile, get, post } from '../api';
import { useAccess } from '../access';
import { DataTable, type Column, useServerList } from '../components/DataTable';
import { day, PageHead, Pill, Tabs, useAction, useConfirm, useLoad } from '../components/ui';

const PAGE = 50;
const email = (c: any): string => (c.isGuest ? c.contactEmail : c.email) ?? '';
const fullName = (c: any) => [c.customerProfile?.firstName, c.customerProfile?.lastName].filter(Boolean).join(' ');
const COLUMNS: Column<any>[] = [
  { key: 'name', label: 'Name', value: fullName, title: true, cell: (c) => <strong>{fullName(c) || '—'}</strong> },
  { key: 'email', label: 'Email', value: email, cell: (c) => <><a href={`mailto:${email(c)}`}>{email(c)}</a> {!c.isGuest && !c.emailVerifiedAt && <Pill tone="amber">Not confirmed</Pill>}</> },
  { key: 'phone', label: 'Phone', sortable: false, value: contactPhone, cell: (c) => (contactPhone(c) ? <a href={`tel:${contactPhone(c)}`}>{contactPhone(c)}</a> : '—') },
  { key: 'points', label: 'Royalty', first: 'desc', value: (c) => (c.isGuest ? null : Number(c.loyaltyAccount?.pointsBalance ?? 0)), cell: (c) => (c.isGuest ? <span className="muted">Guest</span> : `${Number(c.loyaltyAccount?.pointsBalance ?? 0).toLocaleString('en-NG')} points`) },
  { key: 'orders', label: 'Orders', num: true, first: 'desc', value: (c) => c._count.orders },
  { key: 'apartments', label: 'Stays', num: true, first: 'desc', value: (c) => c._count.reservations },
  { key: 'joined', label: 'Joined', first: 'desc', value: (c) => c.createdAt, cell: (c) => <span className="small">{day(c.createdAt)}</span> },
];

export function CustomersPage() {
  const [params] = useSearchParams();
  const [kind, setKind] = useState<'' | 'members' | 'guests'>('');
  const list = useServerList({ key: 'joined', dir: 'desc' }, params.get('q') ?? '');
  const { me } = useAccess();
  const { run } = useAction();
  const { ask, dialog } = useConfirm();
  // Deleting customers is for group-wide administrators only (the server checks this too).
  const canDelete = !!me?.permissions['roles:assign']?.includes('*');
  const customers = useLoad(() => get<{ data: any[]; members: number; meta: { total: number; totalPages: number } }>(`/admin/customers?pageSize=${PAGE}&${list.query}${kind ? `&kind=${kind}` : ''}`), [list.query, kind]);
  const filter = { ...(kind ? { kind } : {}), ...(list.q ? { q: list.q } : {}) };
  // Unlike everything else, this erases someone's personal details for good, so it asks once.
  const remove = (ids: string[], what: string, all: boolean) =>
    ask(`Delete ${what}? Names, emails, phones and addresses are erased and cannot be brought back. Past orders and payments stay, without a name.`, () =>
      void run(async () => {
        await post('/admin/customers/bulk-delete', all ? { allMatching: true, filter } : { ids });
        await customers.reload();
      }, `${what} deleted`), 'Delete');
  const d = customers.data;
  return (
    <>
      <PageHead title="Customers" subtitle={d ? `${d.members.toLocaleString('en-NG')} Royalty ${d.members === 1 ? 'Member' : 'Members'}, and everyone who bought as a guest.` : undefined} />
      <div className="toolbar">
        <Tabs value={kind} onChange={(v) => { setKind(v); list.setPage(1); }} options={[{ value: '', label: 'Everyone' }, { value: 'members', label: 'Royalty Members' }, { value: 'guests', label: 'Guests' }]} />
      </div>
      {dialog}
      <DataTable
        scope={kind}
        rows={d?.data}
        loading={customers.loading}
        error={customers.error}
        columns={COLUMNS}
        id={(c) => c.id}
        name={(c) => fullName(c) || email(c)}
        noun={['customer', 'customers']}
        empty="No customers here."
        search="Search name, email or phone"
        server={list.bind(d?.meta, PAGE)}
        exportName="nimpat-customers"
        onExport={() => downloadFile(`/admin/customers/export?${new URLSearchParams(filter)}`, `nimpat-customers-${new Date().toISOString().slice(0, 10)}.csv`)}
        onDelete={canDelete ? remove : undefined}
      />
    </>
  );
}
