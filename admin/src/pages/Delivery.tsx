import { useState } from 'react';
import { get, patch, post } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import { useTrash } from '../components/trash';
import { Field, Modal, MoneyInput, PageHead, StatusPill, useAction, useConfirm, useLoad } from '../components/ui';
import { formatNaira } from '../money';

interface Zone {
  id: string;
  name: string;
  state: string;
  cities: string[];
  feeMinor: number;
  freeAboveMinor: number | null;
  estimatedHours: number | null;
  bulkFeeMinor: number | null;
  bulkFromQty: number | null;
  isActive: boolean;
  payOnDeliveryEnabled: boolean;
  verification: string;
}

const DIVISION = 'water-drinks-wines';

const COLUMNS: Column<Zone>[] = [
  { key: 'name', label: 'Zone', title: true, value: (z) => z.name, cell: (z) => <strong>{z.name}</strong> },
  { key: 'areas', label: 'Areas', value: (z) => (z.cities.length ? z.cities.join(', ') : `All of ${z.state}`), cell: (z) => <span className="small">{z.cities.length ? z.cities.join(', ') : <span className="muted">All of {z.state}</span>}</span> },
  { key: 'fee', label: 'Fee', num: true, money: true, first: 'desc', value: (z) => z.feeMinor, cell: (z) => formatNaira(z.feeMinor) },
  { key: 'bulk', label: 'Larger orders', num: true, money: true, first: 'desc', value: (z) => z.bulkFeeMinor, cell: (z) => (z.bulkFeeMinor !== null && z.bulkFromQty ? <>{formatNaira(z.bulkFeeMinor)}<div className="muted small">from {z.bulkFromQty} items</div></> : '—') },
  { key: 'free', label: 'Free above', num: true, money: true, value: (z) => z.freeAboveMinor, cell: (z) => formatNaira(z.freeAboveMinor) },
  { key: 'time', label: 'Delivery time', num: true, value: (z) => z.estimatedHours, cell: (z) => (z.estimatedHours ? `${z.estimatedHours} h` : '—') },
  { key: 'pod', label: 'Pay on delivery', value: (z) => (z.payOnDeliveryEnabled ? 'Allowed' : 'Off') },
  { key: 'status', label: 'Status', value: (z) => (z.isActive ? 'ACTIVE' : 'INACTIVE'), cell: (z) => <><StatusPill status={z.isActive ? 'ACTIVE' : 'INACTIVE'} />{z.verification !== 'VERIFIED' && <div className="muted small">{z.verification === 'DEV_SAMPLE' ? 'sample, not charged' : 'unconfirmed, not charged'}</div>}</> },
];

export function DeliveryPage() {
  const zones = useLoad(() => get<Zone[]>(`/admin/delivery/zones?division=${DIVISION}`));
  const [editing, setEditing] = useState<Zone | 'new' | null>(null);
  const { run, busy } = useAction();
  const { ask, dialog } = useConfirm();
  const trash = useTrash('zone', zones.reload);
  const switchMany = (list: Zone[], isActive: boolean, clear: () => void) =>
    run(async () => {
      await Promise.all(list.map((z) => patch(`/admin/delivery/zones/${z.id}`, { isActive })));
      clear();
      await zones.reload();
    }, isActive ? 'Switched on' : 'Switched off');
  // Every shop that delivers gets the same rings; a shop this person cannot manage is skipped.
  const rings = () =>
    ask(
      'Set the Abuja delivery fees for every shop? Wuye and Utako free; Jabi, Jahi, Wuse, Garki and Central Area ₦5,000; Gudu and Apo ₦7,000; Gwarinpa, Asokoro and Guzape ₦7,000 (₦10,000 for orders of 10 items or more); Lugbe, Games Village, Galadimawa and outer areas ₦10,000; Airport ₦15,000. Other Abuja areas ₦10,000. You can change any zone afterwards.',
      () => void run(async () => {
        const shops = ['water-drinks-wines', 'pharmacy-laboratory', 'retail-general-supplies'];
        const results = await Promise.allSettled(shops.map((division) => post('/admin/delivery/abuja-rings', { division })));
        if (results.every((r) => r.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason;
        await zones.reload();
      }, 'Abuja delivery fees are set and live'),
      'Set the fees',
    );

  return (
    <>
      <PageHead
        title="Delivery fees"
        subtitle="Water, Drinks & Wines delivery areas. A zone that lists cities is used before a whole-state zone."
        actions={<><button className="btn" disabled={busy} onClick={rings}>Set Abuja delivery fees</button><button className="btn primary" onClick={() => setEditing('new')}>+ Add zone</button></>}
      />
      <DataTable
        rows={zones.data}
        loading={zones.loading}
        error={zones.error}
        columns={COLUMNS}
        id={(z) => z.id}
        name={(z) => z.name}
        noun={['zone', 'zones']}
        empty="No zones yet, so customers cannot choose delivery."
        initialSort={{ key: 'name', dir: 'asc' }}
        search="Search zone or area"
        exportName="nimpat-delivery-fees"
        actions={(z) => <button className="btn sm" onClick={() => setEditing(z)}>Edit</button>}
        bulk={(_, list, clear) => <><button className="btn sm" onClick={() => void switchMany(list, true, clear)}>Switch on</button><button className="btn sm" onClick={() => void switchMany(list, false, clear)}>Switch off</button></>}
        onDelete={trash}
      />
      {dialog}
      {editing && <ZoneForm zone={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void zones.reload(); }} />}
    </>
  );
}

function ZoneForm({ zone, onClose, onSaved }: { zone?: Zone; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const [name, setName] = useState(zone?.name ?? '');
  const [state, setState] = useState(zone?.state ?? 'FCT');
  const [cities, setCities] = useState(zone?.cities.join(', ') ?? '');
  const [fee, setFee] = useState<number | null>(zone?.feeMinor ?? null);
  const [freeAbove, setFreeAbove] = useState<number | null>(zone?.freeAboveMinor ?? null);
  const [bulkFee, setBulkFee] = useState<number | null>(zone?.bulkFeeMinor ?? null);
  const [bulkFrom, setBulkFrom] = useState(zone?.bulkFromQty ? String(zone.bulkFromQty) : '');
  const [hours, setHours] = useState(zone?.estimatedHours ? String(zone.estimatedHours) : '');
  const [active, setActive] = useState(zone?.isActive ?? true);
  const [pod, setPod] = useState(zone?.payOnDeliveryEnabled ?? false);
  const valid = name.trim().length >= 2 && state.trim().length >= 2 && fee !== null;

  const save = () =>
    run(async () => {
      const body = {
        name: name.trim(),
        state: state.trim(),
        cities: cities.split(',').map((c) => c.trim()).filter(Boolean),
        feeMinor: fee,
        ...(freeAbove !== null ? { freeAboveMinor: freeAbove } : {}),
        ...(hours ? { estimatedHours: Number(hours) } : {}),
        bulkFeeMinor: bulkFee !== null && bulkFrom ? bulkFee : null,
        bulkFromQty: bulkFee !== null && bulkFrom ? Number(bulkFrom) : null,
        isActive: active,
        payOnDeliveryEnabled: pod,
      };
      if (zone) await patch(`/admin/delivery/zones/${zone.id}`, body);
      else await post('/admin/delivery/zones', { ...body, division: DIVISION });
    }, 'Delivery zone saved').then((ok) => ok && onSaved());

  return (
    <Modal
      title={zone ? `Edit ${zone.name}` : 'Add delivery zone'}
      onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!valid || busy} onClick={() => void save()}>Save</button></>}
    >
      <div className="form-grid">
        <Field label="Zone name"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Abuja central" /></Field>
        <Field label="State"><input value={state} onChange={(e) => setState(e.target.value)} placeholder="FCT" /></Field>
        <Field label="Cities / areas" hint="Comma-separated. Leave empty to cover the whole state." full>
          <input value={cities} onChange={(e) => setCities(e.target.value)} placeholder="Wuye, Maitama, Garki" />
        </Field>
        <Field label="Delivery fee (₦)"><MoneyInput value={fee} onChange={setFee} /></Field>
        <Field label="Free delivery above (₦)" hint="Optional"><MoneyInput value={freeAbove} onChange={setFreeAbove} placeholder="—" /></Field>
        <Field label="Larger-order fee (₦)" hint="Optional: charged instead, for bigger orders"><MoneyInput value={bulkFee} onChange={setBulkFee} placeholder="—" /></Field>
        <Field label="Larger order means" hint="Number of items (packs) or more"><input inputMode="numeric" value={bulkFrom} onChange={(e) => setBulkFrom(e.target.value.replace(/\D/g, ''))} placeholder="e.g. 10" /></Field>
        <Field label="Delivery time (hours)"><input inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))} /></Field>
        <Field label="Status"><label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active</label></Field>
        <Field label="Pay on delivery" hint="The department's payment rules must allow it too"><label className="check"><input type="checkbox" checked={pod} onChange={(e) => setPod(e.target.checked)} /> Allow in this zone</label></Field>
      </div>
    </Modal>
  );
}
