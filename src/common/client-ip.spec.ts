import { clientIpMiddleware } from './client-ip';

const KEY = 'k'.repeat(48);

function run(proxyKey: string | undefined, headers: Record<string, string>) {
  const req: any = { headers: { ...headers }, ip: '34.1.2.3', header: (n: string) => req.headers[n] };
  const next = jest.fn();
  clientIpMiddleware(proxyKey)(req, {} as any, next);
  expect(next).toHaveBeenCalledTimes(1);
  return req;
}

describe('visitor address from the website server', () => {
  it('uses the visitor address when the key is right, and hides the key from the rest of the app', () => {
    const req = run(KEY, { 'x-web-proxy-key': KEY, 'x-web-client-ip': '102.89.1.2' });
    expect(req.ip).toBe('102.89.1.2');
    expect(req.headers).toEqual({});
    expect(run(KEY, { 'x-web-proxy-key': KEY, 'x-web-client-ip': '2c0f:f5c0::1' }).ip).toBe('2c0f:f5c0::1');
  });

  it('ignores the address without the right key, so nobody can pretend to be someone else', () => {
    expect(run(KEY, { 'x-web-client-ip': '102.89.1.2' }).ip).toBe('34.1.2.3');
    expect(run(KEY, { 'x-web-proxy-key': 'x'.repeat(48), 'x-web-client-ip': '102.89.1.2' }).ip).toBe('34.1.2.3');
    expect(run(undefined, { 'x-web-proxy-key': '', 'x-web-client-ip': '102.89.1.2' }).ip).toBe('34.1.2.3');
  });

  it('ignores something that is not an address', () => {
    expect(run(KEY, { 'x-web-proxy-key': KEY, 'x-web-client-ip': 'evil' }).ip).toBe('34.1.2.3');
  });
});
