import { API, Harness } from './harness';

/** Deleting in the dashboard: the item leaves every list at once, for staff and customers, and can be put back. */
const h = new Harness();
let admin: object;
beforeAll(async () => {
  await h.start();
  admin = (await h.admin()).auth;
});
afterAll(() => h.stop());

const remove = (kind: string, ids: string[], auth = admin) => h.http.post(`${API}/admin/trash/delete`).set(auth).send({ kind, ids });
const restore = (kind: string, ids: string[]) => h.http.post(`${API}/admin/trash/restore`).set(admin).send({ kind, ids });
const names = async (path: string, auth?: object) => {
  const r = h.http.get(`${API}${path}`);
  const body = (await (auth ? r.set(auth) : r).expect(200)).body;
  return JSON.stringify(body);
};

async function treatment() {
  const name = `Delete me ${Date.now()}${Math.random()}`;
  const t = (await h.http.post(`${API}/admin/spa/treatments`).set(admin).send({ name, slug: `del-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, durationMinutes: 60, priceMinor: 10000 }).expect(201)).body;
  return { id: t.id as string, name };
}

it('removes a spa treatment from the dashboard list, and Undo brings it back as it was', async () => {
  const t = await treatment();
  expect(await names('/admin/spa/treatments', admin)).toContain(t.name);
  expect((await remove('treatment', [t.id]).expect(200)).body).toMatchObject({ deleted: 1, ids: [t.id] });
  expect(await names('/admin/spa/treatments', admin)).not.toContain(t.name);
  expect(await names('/spa/treatments')).not.toContain(t.name);
  expect(await names(`/admin/trash?q=${encodeURIComponent(t.name)}`, admin)).toContain(t.name);
  // Deleting twice does nothing more.
  expect((await remove('treatment', [t.id]).expect(200)).body).toMatchObject({ deleted: 0, notFound: 1 });
  await restore('treatment', [t.id]).expect(200);
  const row = await h.prisma.spaTreatment.findUniqueOrThrow({ where: { id: t.id } });
  expect(row).toMatchObject({ isActive: true, deletedAt: null });
  expect(await names('/admin/spa/treatments', admin)).toContain(t.name);
});

it('removes a product from the shop and the dashboard', async () => {
  const p = (await h.http.get(`${API}/catalog/products`).query({ division: 'water-drinks-wines', pageSize: 1 }).expect(200)).body.data[0];
  await remove('product', [p.id]).expect(200);
  await h.http.get(`${API}/catalog/products/${p.slug}`).expect(404);
  const q = encodeURIComponent(p.name);
  expect(await names(`/admin/catalog/products?pageSize=100&q=${q}`, admin)).not.toContain(p.id);
  await restore('product', [p.id]).expect(200);
  await h.http.get(`${API}/catalog/products/${p.slug}`).expect(200);
});

it('frees the time of a deleted spa booking, and hides it from the customer', async () => {
  const c = await h.customer();
  const t = await treatment();
  const at = new Date(Date.now() + 86_400_000);
  const a = await h.prisma.spaAppointment.create({ data: { appointmentNumber: `SPA-T-${Date.now()}`, treatmentId: t.id, userId: c.id, startsAt: at, endsAt: new Date(at.getTime() + 3_600_000), priceMinor: 10000n, amountPaidMinor: 10000n, paymentStatus: 'PAID', status: 'CONFIRMED' } });
  await remove('appointment', [a.id]).expect(200);
  expect((await h.prisma.spaAppointment.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CANCELLED');
  expect(await names('/admin/spa/appointments?pageSize=100', admin)).not.toContain(a.appointmentNumber);
  await restore('appointment', [a.id]).expect(200);
  expect((await h.prisma.spaAppointment.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
});

it('keeps to the department, and only managers delete what has been paid for', async () => {
  const t = await treatment();
  const drinks = await h.staff('DEPARTMENT_MANAGER', 'water-drinks-wines');
  expect((await remove('treatment', [t.id], drinks.auth).expect(200)).body).toMatchObject({ deleted: 0, skipped: [expect.objectContaining({ reason: 'Not your department' })] });
  expect(await names('/admin/trash?pageSize=100', drinks.auth)).not.toContain('"kind":"treatment"');

  const c = await h.customer();
  const division = await h.prisma.division.findUniqueOrThrow({ where: { slug: 'water-drinks-wines' } });
  const o = await h.prisma.order.create({ data: { orderNumber: `ORD-T-${Date.now()}`, divisionId: division.id, userId: c.id, status: 'ACCEPTED', fulfilmentType: 'PICKUP', subtotalMinor: 100n, totalMinor: 100n, amountPaidMinor: 100n, paymentStatus: 'PAID' } });
  const worker = await h.staff('DEPARTMENT_STAFF', 'water-drinks-wines');
  expect((await remove('order', [o.id], worker.auth).expect(200)).body.deleted).toBe(0);
  expect((await remove('order', [o.id], drinks.auth).expect(200)).body.deleted).toBe(1);
  await h.http.post(`${API}/admin/trash/delete`).set(c.auth).send({ kind: 'order', ids: [o.id] }).expect(403);
});

it('leaves test-mode Paystack payments out of the figures once payments are live', async () => {
  const c = await h.customer();
  const division = await h.prisma.division.findUniqueOrThrow({ where: { slug: 'water-drinks-wines' } });
  const o = await h.prisma.order.create({ data: { orderNumber: `ORD-P-${Date.now()}`, divisionId: division.id, userId: c.id, fulfilmentType: 'PICKUP', subtotalMinor: 100n, totalMinor: 100n } });
  const ref = `NP1-TST-${Date.now()}`;
  await h.prisma.payment.create({ data: { reference: ref, purpose: 'ORDER', divisionId: division.id, userId: c.id, orderId: o.id, amountMinor: 100n, status: 'SUCCESS', paidAt: new Date(), isTest: true } });
  const seen = async () => (await h.http.get(`${API}/admin/payments`).query({ q: ref }).set(admin).expect(200)).body.meta.total;
  const was = process.env.PAYSTACK_MODE;
  expect(await seen()).toBe(1);
  process.env.PAYSTACK_MODE = 'live';
  try {
    expect(await seen()).toBe(0);
  } finally {
    if (was === undefined) delete process.env.PAYSTACK_MODE;
    else process.env.PAYSTACK_MODE = was;
  }
});
