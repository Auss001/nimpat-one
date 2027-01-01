import { API, Harness } from './harness';

/** The dashboard's bulk tools: export to a spreadsheet, delete many customers, delete many unpaid orders. */
const h = new Harness();
let admin: object;
const DRINKS = 'water-drinks-wines';

beforeAll(async () => {
  await h.start();
  admin = (await h.admin()).auth;
});
afterAll(() => h.stop());

async function unpaidOrder(c: { auth: object }) {
  const products = await h.http.get(`${API}/catalog/products`).query({ division: DRINKS, pageSize: 1 }).expect(200);
  const v = products.body.data[0].variants[0];
  await h.stock(v.sku, 500);
  await h.http.post(`${API}/carts/items`).set(c.auth).send({ variantId: v.id, quantity: 1 }).expect((r: { status: number }) => expect(r.status).toBeLessThan(300));
  return (await h.http.post(`${API}/orders`).set(c.auth).send({ division: DRINKS, fulfilmentType: 'PICKUP' }).expect(201)).body;
}

describe('customers', () => {
  it('exports the customers matching a search as a spreadsheet', async () => {
    const c = await h.customer();
    const res = await h.http.get(`${API}/admin/customers/export`).query({ q: c.email }).set(admin).expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.text).toContain('First name');
    expect(res.text).toContain(c.email);
  });

  it('deletes picked customers: they cannot sign in, and are gone from the list', async () => {
    const [a, b] = [await h.customer(), await h.customer()];
    const res = await h.http.post(`${API}/admin/customers/bulk-delete`).set(admin).send({ ids: [a.id, b.id] }).expect(200);
    expect(res.body.deleted).toBe(2);
    await h.http.get(`${API}/auth/me`).set(a.auth).expect(401);
    const list = await h.http.get(`${API}/admin/customers`).query({ q: b.email }).set(admin).expect(200);
    expect(list.body.data).toHaveLength(0);
  });

  it('is for administrators only', async () => {
    const manager = await h.staff('DEPARTMENT_MANAGER', DRINKS);
    const c = await h.customer();
    await h.http.post(`${API}/admin/customers/bulk-delete`).set(manager.auth).send({ ids: [c.id] }).expect(403);
  });
});

describe('orders', () => {
  it('exports orders as a spreadsheet', async () => {
    const c = await h.customer();
    const o = await unpaidOrder(c);
    const res = await h.http.get(`${API}/admin/orders/export`).query({ q: o.orderNumber }).set(admin).expect(200);
    expect(res.text).toContain(o.orderNumber);
  });

  it('deletes any picked order at once, paid or not, and can put them back', async () => {
    const c = await h.customer();
    const unpaid = await unpaidOrder(c);
    const paid = await unpaidOrder(c);
    await h.prisma.order.update({ where: { id: paid.id }, data: { status: 'PROCESSING', amountPaidMinor: 100n } });
    // A checkout that was started and left: this used to make the delete fail.
    const division = await h.prisma.division.findUniqueOrThrow({ where: { slug: DRINKS } });
    const pay = await h.prisma.payment.create({ data: { reference: `NP1-DEL-${unpaid.id.slice(0, 8)}`, purpose: 'ORDER', divisionId: division.id, userId: c.id, orderId: unpaid.id, amountMinor: 1000n, status: 'PENDING' } });
    const item = await h.prisma.orderItem.findFirstOrThrow({ where: { orderId: unpaid.id } });
    const held = async () => (await h.prisma.stockLevel.findFirstOrThrow({ where: { variantId: item.variantId } })).quantityReserved;
    const before = await held();

    const res = await h.http.post(`${API}/admin/orders/bulk-delete`).set(admin).send({ ids: [unpaid.id, paid.id] }).expect(200);
    expect(res.body).toMatchObject({ deleted: 2, skipped: [] });
    expect(await held()).toBe(before - item.quantity);
    for (const o of [unpaid, paid]) {
      const list = await h.http.get(`${API}/admin/orders`).query({ q: o.orderNumber }).set(admin).expect(200);
      expect(list.body.data).toHaveLength(0);
    }
    // The payment record itself is never erased.
    expect((await h.prisma.payment.findUniqueOrThrow({ where: { id: pay.id } })).status).toBe('ABANDONED');

    await h.http.post(`${API}/admin/trash/restore`).set(admin).send({ kind: 'order', ids: [unpaid.id, paid.id] }).expect(200);
    const back = await h.http.get(`${API}/admin/orders`).query({ q: paid.orderNumber }).set(admin).expect(200);
    expect(back.body.data[0].status).toBe('PROCESSING');
    expect((await h.prisma.order.findUniqueOrThrow({ where: { id: unpaid.id } })).status).toBe('CANCELLED');
    expect(await held()).toBe(before - item.quantity);
  });

  it('sorts the whole list by a column', async () => {
    const totals = async (dir: string) => (await h.http.get(`${API}/admin/orders`).query({ sort: 'total', dir, pageSize: 100 }).set(admin).expect(200)).body.data.map((o: { totalMinor: number }) => o.totalMinor);
    const up = await totals('asc');
    expect(up).toEqual([...up].sort((a: number, b: number) => a - b));
    const down = await totals('desc');
    expect(down).toEqual([...down].sort((a: number, b: number) => b - a));
    await h.http.get(`${API}/admin/orders`).query({ sort: 'secret' }).set(admin).expect(400);
  });
});
