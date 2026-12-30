/** Website visitors each get their own rate limit, although they all arrive through one web server. */
process.env.WEB_PROXY_KEY = 'e2e-web-proxy-key-0123456789abcdefghijkl';
import { API, Harness } from './harness';

const h = new Harness();
beforeAll(async () => {
  await h.start();
  process.env.AUTH_RATE_LIMIT_MAX = '3'; // read on each request by the sign-in routes
});
afterAll(() => h.stop());

const tryLogin = (ip: string, key = process.env.WEB_PROXY_KEY as string) =>
  h.http.post(`${API}/auth/login`).set('X-Web-Client-Ip', ip).set('X-Web-Proxy-Key', key).send({ email: 'nobody@example.test', password: 'wrong-password-1' }).then((r: { status: number }) => r.status);

it('one visitor hitting the limit does not lock out another', async () => {
  for (let i = 0; i < 3; i++) expect(await tryLogin('102.89.1.2')).toBe(401);
  expect(await tryLogin('102.89.1.2')).toBe(429);
  expect(await tryLogin('102.89.1.3')).toBe(401);
});

it('changing the address without the key does not escape the limit', async () => {
  const codes: number[] = [];
  for (let i = 0; i < 4; i++) codes.push(await tryLogin(`102.90.0.${i}`, 'not-the-key'));
  expect(codes).toEqual([401, 401, 401, 429]);
});
