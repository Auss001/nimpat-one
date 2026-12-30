import { NextFunction, Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export const CLIENT_IP_HEADER = 'x-web-client-ip';
export const WEB_PROXY_KEY_HEADER = 'x-web-proxy-key';

/**
 * The website and dashboard reach the API through their own web server (deploy/web.nginx.conf.template), so without
 * help every visitor looks like that one server: they would share one rate limit, and the security log would hold
 * Google's address instead of theirs. The web server passes on the visitor's address with a key only it and the API
 * know. Without the right key the header is ignored, so nobody can pretend to be another address.
 */
export function clientIpMiddleware(proxyKey: string | undefined) {
  const expected = proxyKey ? Buffer.from(proxyKey) : null;
  return (req: Request, _res: Response, next: NextFunction): void => {
    const given = Buffer.from(req.header(WEB_PROXY_KEY_HEADER) ?? '');
    const ip = req.header(CLIENT_IP_HEADER)?.trim() ?? '';
    if (expected && isIP(ip) && given.length === expected.length && timingSafeEqual(given, expected)) {
      Object.defineProperty(req, 'ip', { value: ip, configurable: true, enumerable: true });
    }
    delete req.headers[WEB_PROXY_KEY_HEADER];
    delete req.headers[CLIENT_IP_HEADER];
    next();
  };
}
