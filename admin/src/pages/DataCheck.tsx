import { useState } from 'react';
import { get, getAll, post } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import { Loading, PageHead, Pill, Tabs, useAction, useConfirm, useLoad } from '../components/ui';
import { formatNaira } from '../money';

type RecordType = 'PRODUCT' | 'APARTMENT_UNIT' | 'VEHICLE' | 'SPA_TREATMENT' | 'SERVICE_OFFERING' | 'DELIVERY_ZONE';
interface Row { id: string; name: string; detail: string; priceMinor: number | null; verification: string }

async function loadRows(type: RecordType): Promise<Row[]> {
  const r = (id: string, name: string, detail: string, priceMinor: number | null, verification: string): Row => ({ id, name, detail, priceMinor, verification });
  switch (type) {
    case 'PRODUCT': {
      const lists = await Promise.all(
        ['water-drinks-wines', 'retail-general-supplies', 'pharmacy-laboratory'].map((d) => getAll<any>(`/admin/catalog/products?division=${d}`).catch(() => [] as any[])),
      );
      return lists.flat().filter((p: any) => p.status !== 'ARCHIVED').map((p: any) => r(p.id, p.name, p.category?.name ?? '', p.variants[0]?.unitPriceMinor ?? null, p.verification));
    }
    case 'APARTMENT_UNIT':
      return (await get<any[]>('/admin/apartments/properties')).flatMap((p) => p.units.map((u: any) => r(u.id, u.name, `${p.name} · ${p.city}`, u.nightlyRateMinor, u.verification)));
    case 'VEHICLE':
      return (await getAll<any>('/admin/vehicles')).filter((v: any) => v.status !== 'ARCHIVED' && v.status !== 'SOLD').map((v: any) => r(v.id, `${v.year} ${v.make} ${v.model}`, v.status, v.priceMinor, v.verification));
    case 'SPA_TREATMENT':
      return (await get<any[]>('/admin/spa/treatments')).map((t) => r(t.id, t.name, `${t.category ?? ''} · ${t.durationMinutes} min`, t.priceMinor, t.verification));
    case 'SERVICE_OFFERING':
      return (await get<any[]>('/admin/services')).map((s) => r(s.id, s.name, s.division.name, s.basePriceMinor, s.verification));
    case 'DELIVERY_ZONE':
      return (await get<any[]>('/admin/delivery/zones?division=water-drinks-wines')).map((z) => r(z.id, z.name, z.cities.length ? z.cities.join(', ') : `All of ${z.state}`, z.feeMinor, z.verification));
  }
}

const TONE: Record<string, 'green' | 'amber' | 'red'> = { VERIFIED: 'green', AWAITING_CONFIRMATION: 'amber', DEV_SAMPLE: 'red' };
const LABEL: Record<string, string> = { VERIFIED: 'Confirmed', AWAITING_CONFIRMATION: 'Awaiting confirmation', DEV_SAMPLE: 'Development sample' };

const COLUMNS: Column<Row>[] = [
  { key: 'name', label: 'Record', title: true, value: (r) => r.name, cell: (r) => <strong>{r.name}</strong> },
  { key: 'detail', label: 'Details', value: (r) => r.detail, cell: (r) => <span className="small muted">{r.detail}</span> },
  { key: 'price', label: 'Price', num: true, money: true, first: 'desc', value: (r) => r.priceMinor, cell: (r) => formatNaira(r.priceMinor) },
  { key: 'status', label: 'Status', value: (r) => LABEL[r.verification], cell: (r) => <Pill tone={TONE[r.verification]}>{LABEL[r.verification]}</Pill> },
];

export function DataCheckPage() {
  const [type, setType] = useState<RecordType>('PRODUCT');
  const audit = useLoad(() => get<any>('/admin/records/audit'));
  const rows = useLoad(() => loadRows(type), [type]);
  const { run, busy } = useAction();
  const { ask, dialog } = useConfirm();

  const apply = (ids: string[], verification: 'VERIFIED' | 'AWAITING_CONFIRMATION', clear: () => void) =>
    run(async () => {
      for (let i = 0; i < ids.length; i += 200) await post('/admin/records/verification', { type, ids: ids.slice(i, i + 200), verification });
      clear();
      await Promise.all([rows.reload(), audit.reload()]);
    }, verification === 'VERIFIED' ? 'Records confirmed' : 'Confirmation removed');

  const m = audit.data?.missing;
  const c = audit.data?.verificationCounts;
  const COUNT_KEY: Record<RecordType, string> = { PRODUCT: 'products', APARTMENT_UNIT: 'apartmentUnits', VEHICLE: 'vehicles', SPA_TREATMENT: 'spaTreatments', SERVICE_OFFERING: 'serviceOfferings', DELIVERY_ZONE: 'deliveryZones' };
  const TAB_LABEL: Record<RecordType, string> = { PRODUCT: 'Products', APARTMENT_UNIT: 'Apartments', VEHICLE: 'Vehicles', SPA_TREATMENT: 'Spa', SERVICE_OFFERING: 'Listings', DELIVERY_ZONE: 'Delivery zones' };

  return (
    <>
      <PageHead title="Data confirmation" subtitle="Customers can only buy or book records the company has confirmed. Check prices and details, then confirm." />
      <Loading error={audit.error} loading={audit.loading && !audit.data} />
      {m && (
        <div className="grid grid-4" style={{ marginBottom: 16 }}>
          <Missing title="Products without stock" items={m.inventoryQuantities} />
          <Missing title="Products without photos" items={m.productPhotos} />
          <Missing title="Products without prices" items={m.productPrices} />
          <Missing title="Apartments without photos" items={m.apartmentPhotos} />
          <Missing title="Vehicles without a deposit" items={m.vehicleDeposits} />
          <Missing title="Treatments without a therapist" items={m.spaTreatmentsWithoutTherapist} />
          <Missing title="Delivery fees to confirm" items={m.deliveryFees} />
          <div className="card stat">
            <div className="label">Payment setup</div>
            <div className="small" style={{ marginTop: 6 }}>{m.receivingBankAccounts}<br />{m.serviceLocations}</div>
          </div>
        </div>
      )}

      <div className="toolbar">
        <Tabs<RecordType>
          value={type}
          onChange={setType}
          options={(Object.keys(TAB_LABEL) as RecordType[]).map((t) => ({ value: t, label: `${TAB_LABEL[t]}${c ? ` (${c[COUNT_KEY[t]].AWAITING_CONFIRMATION})` : ''}` }))}
        />
      </div>
      {dialog}
      <DataTable
        scope={type}
        rows={rows.data}
        loading={rows.loading}
        error={rows.error}
        columns={COLUMNS}
        id={(r) => r.id}
        name={(r) => r.name}
        noun={['record', 'records']}
        empty="Nothing here."
        initialSort={{ key: 'status', dir: 'asc' }}
        search="Search records"
        exportName="nimpat-records"
        pageSize={100}
        bulk={(ids, _, clear) => <>
          <button className="btn sm primary" disabled={busy} onClick={() => ask(`Confirm ${ids.length} record${ids.length === 1 ? '' : 's'}? Once they are active and in stock, customers can buy or book them at the prices shown.`, () => void apply(ids, 'VERIFIED', clear), 'Confirm records')}>Confirm</button>
          <button className="btn sm" disabled={busy} onClick={() => void apply(ids, 'AWAITING_CONFIRMATION', clear)}>Remove confirmation</button>
        </>}
      />
    </>
  );
}

function Missing({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="card stat">
      <div className="label">{title}</div>
      <div className="value" style={items.length ? { color: 'var(--brand)' } : undefined}>{items.length}</div>
      {items.length > 0 && <div className="small muted" style={{ marginTop: 2 }} title={items.join(', ')}>{items.slice(0, 2).join(', ')}{items.length > 2 ? '…' : ''}</div>}
    </div>
  );
}
