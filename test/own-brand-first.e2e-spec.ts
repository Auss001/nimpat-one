import { API, Harness } from './harness';

/** Venida, Nimpat's own water, comes before other brands, and paging neither repeats nor drops anything. */
const h = new Harness();
const WDW = 'water-drinks-wines';
const stamp = `Ownbrand${Date.now()}`;
beforeAll(async () => {
  await h.start();
  const admin = await h.admin();
  let n = 0;
  for (const [name, brand] of [['Aqua', 'Aqua'], ['Bare', null], ['Swan', 'Swan'], ['Venida B', 'Venida'], ['Venida A', 'VENIDA']] as const) {
    const p = (await h.http.post(`${API}/admin/catalog/products`).set(admin.auth).send({
      division: WDW, name: `${stamp} ${name}`, slug: `${stamp}-${++n}`.toLowerCase(), status: 'ACTIVE', ...(brand ? { brand } : {}),
      variants: [{ sku: `${stamp}-${n}`.toUpperCase(), name: 'Pack', unitPriceMinor: 100000 * n }],
    }).expect(201)).body;
    await h.prisma.product.update({ where: { id: p.id }, data: { verification: 'VERIFIED' } });
    await h.prisma.productImage.create({ data: { productId: p.id, url: '/media/test.webp' } });
  }
});
afterAll(() => h.stop());

const names = async (query: object) => {
  const { data, meta } = (await h.http.get(`${API}/catalog/products`).query({ division: WDW, q: stamp, ...query }).expect(200)).body;
  expect(meta.total).toBe(5);
  return data.map((p: { name: string }) => p.name.replace(`${stamp} `, ''));
};

it('lists Venida first, then the rest by name', async () => {
  expect(await names({ pageSize: 20 })).toEqual(['Venida A', 'Venida B', 'Aqua', 'Bare', 'Swan']);
});
it('keeps that order across pages', async () => {
  expect(await names({ pageSize: 3, page: 1 })).toEqual(['Venida A', 'Venida B', 'Aqua']);
  expect(await names({ pageSize: 3, page: 2 })).toEqual(['Bare', 'Swan']);
  expect(await names({ pageSize: 1, page: 2 })).toEqual(['Venida B']);
  expect(await names({ pageSize: 1, page: 3 })).toEqual(['Aqua']);
});
it('leaves newest-first alone', async () => {
  expect((await names({ pageSize: 20, sort: 'newest' }))[0]).toBe('Venida A');
  expect((await names({ pageSize: 20, sort: 'newest' })).at(-1)).toBe('Aqua');
});
