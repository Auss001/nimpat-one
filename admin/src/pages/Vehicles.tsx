import { useState } from 'react';
import { getAll, patch, post } from '../api';
import { DataTable, type Column } from '../components/DataTable';
import { useTrash } from '../components/trash';
import { BulkPhotoUpload, PhotoManager, type PhotoTarget } from '../components/PhotoManager';
import { Field, InlinePrice, Modal, MoneyInput, PageHead, StatusPill, useAction, useLoad, InAppPill, type InApp } from '../components/ui';
import { formatNaira, slugify } from '../money';

type VStatus = 'DRAFT' | 'AVAILABLE' | 'RESERVED' | 'SOLD' | 'ARCHIVED';
interface Vehicle {
  /** Whether customers can see it right now, worked out by the server with the app's own rules. */
  inApp?: InApp;
  id: string;
  slug: string;
  make: string;
  model: string;
  year: number;
  trim: string | null;
  condition: 'BRAND_NEW' | 'FOREIGN_USED' | 'NIGERIAN_USED' | null;
  transmission: string | null;
  fuelType: string | null;
  colour: string | null;
  mileageKm: number | null;
  priceMinor: number | null;
  depositMinor: number | null;
  customsCleared: boolean;
  description: string | null;
  status: VStatus;
  images: { url: string }[];
}
const CONDITION = { BRAND_NEW: 'Brand new', FOREIGN_USED: 'Foreign used', NIGERIAN_USED: 'Nigerian used' };

export function VehiclesPage() {
  const vehicles = useLoad(() => getAll<Vehicle>('/admin/vehicles').then((r) => r.filter((v) => v.make !== 'DevSample')));
  const [editing, setEditing] = useState<Vehicle | 'new' | null>(null);
  const [bulk, setBulk] = useState(false);
  const [photos, setPhotos] = useState<PhotoTarget | null>(null);
  const { run } = useAction();

  const savePrice = (v: Vehicle, kobo: number) =>
    run(async () => {
      await patch(`/admin/vehicles/${v.id}`, { priceMinor: kobo });
      await vehicles.reload();
    }, `${v.make} ${v.model}: ${formatNaira(kobo)}`);

  const trash = useTrash('vehicle', vehicles.reload);
  const setStatus = (list: Vehicle[], status: VStatus, clear: () => void) =>
    run(async () => {
      await Promise.all(list.map((v) => patch(`/admin/vehicles/${v.id}`, { status })));
      clear();
      await vehicles.reload();
    }, 'Cars updated');
  const columns: Column<Vehicle>[] = [
    { key: 'name', label: 'Car', title: true, value: (v) => `${v.make} ${v.model} ${v.year}`, cell: (v) => <div className="with-thumb">{v.images[0] ? <img className="thumb car" src={v.images[0].url} alt="" /> : <div className="thumb car" title="No photo" />}<div><strong>{v.make} {v.model}</strong><div className="muted small">{[v.trim, v.colour, v.transmission?.toLowerCase(), v.fuelType?.toLowerCase(), v.customsCleared ? 'customs cleared' : null].filter(Boolean).join(' · ')}</div></div></div> },
    { key: 'year', label: 'Year', num: true, first: 'desc', value: (v) => v.year },
    { key: 'condition', label: 'Condition', value: (v) => (v.condition ? CONDITION[v.condition] : null), cell: (v) => (v.condition ? CONDITION[v.condition] : <span className="muted">Not stated</span>) },
    { key: 'mileage', label: 'Mileage', num: true, value: (v) => v.mileageKm, cell: (v) => (v.mileageKm !== null ? `${v.mileageKm.toLocaleString()} km` : '—') },
    { key: 'price', label: 'Price', num: true, money: true, first: 'desc', value: (v) => v.priceMinor, cell: (v) => <InlinePrice minor={v.priceMinor} onSave={(k) => savePrice(v, k)} /> },
    { key: 'deposit', label: 'Deposit', num: true, money: true, first: 'desc', value: (v) => v.depositMinor, cell: (v) => (v.depositMinor ? formatNaira(v.depositMinor) : <span className="muted">None</span>) },
    { key: 'status', label: 'Status', value: (v) => v.status, cell: (v) => <StatusPill status={v.status} /> },
    { key: 'app', label: 'In the app', value: (v) => (v.inApp?.live ? 'In the app' : `Hidden: ${v.inApp?.why ?? ''}`), cell: (v) => <InAppPill inApp={v.inApp} /> },
  ];

  return (
    <>
      <PageHead
        title="Automobiles"
        subtitle="Showroom vehicles. Customers book inspections or test drives; set a deposit to allow an online deposit hold."
        actions={<><button className="btn" onClick={() => setBulk(true)}>Upload photos & details</button><button className="btn primary" onClick={() => setEditing('new')}>+ Add vehicle</button></>}
      />
      {bulk && <BulkPhotoUpload cars onClose={() => setBulk(false)} onChanged={() => void vehicles.reload()} />}
      <DataTable
        rows={vehicles.data}
        loading={vehicles.loading}
        error={vehicles.error}
        columns={columns}
        id={(v) => v.id}
        name={(v) => `${v.year} ${v.make} ${v.model}`}
        noun={['car', 'cars']}
        empty="No cars yet."
        initialSort={{ key: 'name', dir: 'asc' }}
        search="Search make, model or colour"
        exportName="nimpat-cars"
        actions={(v) => <><button className="btn sm" onClick={() => setEditing(v)}>Edit</button><button className="btn sm" onClick={() => setPhotos({ owner: 'vehicle', id: v.id })}>Photos</button></>}
        bulk={(_, list, clear) => <><button className="btn sm" onClick={() => void setStatus(list, 'AVAILABLE', clear)}>Mark available</button><button className="btn sm" onClick={() => void setStatus(list, 'SOLD', clear)}>Mark sold</button><button className="btn sm" onClick={() => void setStatus(list, 'DRAFT', clear)}>Hide</button></>}
        onDelete={trash}
      />
      {photos && <PhotoManager {...photos} onClose={() => setPhotos(null)} onChanged={() => void vehicles.reload()} />}
      {editing && <VehicleForm vehicle={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void vehicles.reload(); }} />}
    </>
  );
}

function VehicleForm({ vehicle, onClose, onSaved }: { vehicle?: Vehicle; onClose: () => void; onSaved: () => void }) {
  const { run, busy } = useAction();
  const [f, setF] = useState({
    make: vehicle?.make ?? '', model: vehicle?.model ?? '', year: String(vehicle?.year ?? new Date().getFullYear()), trim: vehicle?.trim ?? '',
    condition: vehicle ? vehicle.condition ?? '' : 'BRAND_NEW', transmission: vehicle?.transmission ?? 'AUTOMATIC', fuelType: vehicle?.fuelType ?? 'PETROL',
    colour: vehicle?.colour ?? '', mileageKm: vehicle?.mileageKm !== null && vehicle?.mileageKm !== undefined ? String(vehicle.mileageKm) : '',
    description: vehicle?.description ?? '', status: vehicle?.status ?? ('AVAILABLE' as VStatus),
  });
  const [customs, setCustoms] = useState(vehicle?.customsCleared ?? false);
  const [price, setPrice] = useState<number | null>(vehicle?.priceMinor ?? null);
  const [deposit, setDeposit] = useState<number | null>(vehicle?.depositMinor ?? null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const valid = f.make.trim() && f.model.trim() && /^\d{4}$/.test(f.year) && (price === null || price > 0) && (deposit === null || deposit > 0);

  const save = () =>
    run(async () => {
      const body: Record<string, unknown> = {
        make: f.make.trim(), model: f.model.trim(), year: Number(f.year), trim: f.trim || undefined, condition: f.condition || null,
        transmission: f.transmission || undefined, fuelType: f.fuelType || undefined, colour: f.colour || undefined,
        mileageKm: f.mileageKm ? Number(f.mileageKm) : undefined, description: f.description || undefined, status: f.status,
        customsCleared: customs, priceMinor: price, ...(deposit !== null ? { depositMinor: deposit } : {}),
      };
      if (vehicle) await patch(`/admin/vehicles/${vehicle.id}`, body);
      else await post('/admin/vehicles', { ...body, slug: `${slugify(`${f.year} ${f.make} ${f.model}`)}-${Date.now().toString(36)}` });
    }, 'Vehicle saved').then((ok) => ok && onSaved());

  return (
    <Modal
      title={vehicle ? `Edit ${vehicle.year} ${vehicle.make} ${vehicle.model}` : 'Add vehicle'}
      onClose={onClose}
      wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!valid || busy} onClick={() => void save()}>Save</button></>}
    >
      <div className="form-grid">
        <Field label="Make"><input value={f.make} onChange={set('make')} /></Field>
        <Field label="Model"><input value={f.model} onChange={set('model')} /></Field>
        <Field label="Year"><input inputMode="numeric" value={f.year} onChange={set('year')} /></Field>
        <Field label="Trim"><input value={f.trim} onChange={set('trim')} /></Field>
        <Field label="Condition">
          <select value={f.condition} onChange={set('condition')}>
            <option value="">Not stated</option>
            {Object.entries(CONDITION).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <Field label="Mileage (km)"><input inputMode="numeric" value={f.mileageKm} onChange={(e) => setF({ ...f, mileageKm: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Transmission"><input value={f.transmission} onChange={set('transmission')} /></Field>
        <Field label="Fuel"><input value={f.fuelType} onChange={set('fuelType')} /></Field>
        <Field label="Colour"><input value={f.colour} onChange={set('colour')} /></Field>
        <Field label="Customs"><label className="check"><input type="checkbox" checked={customs} onChange={(e) => setCustoms(e.target.checked)} /> Customs duty fully paid</label></Field>
        <Field label="Price (₦)"><MoneyInput value={price} onChange={setPrice} /></Field>
        <Field label="Online deposit (₦)" hint="Leave empty to disable deposit holds"><MoneyInput value={deposit} onChange={setDeposit} placeholder="—" /></Field>
        <Field label="Description" full><textarea value={f.description} onChange={set('description')} /></Field>
        <Field label="Status">
          <select value={f.status} onChange={set('status')}>
            <option value="AVAILABLE">Available</option><option value="RESERVED">Reserved</option><option value="SOLD">Sold</option>
            <option value="DRAFT">Hidden</option><option value="ARCHIVED">Archived</option>
          </select>
        </Field>
      </div>
    </Modal>
  );
}
