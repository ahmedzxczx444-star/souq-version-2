// Who a request comes from. Sign-in, verification-code and AI limits are
// counted per visitor address, so a wrong one is serious: if it belongs to a
// proxy, strangers share one limit and can lock each other out.
//
// On Railway, Express cannot work the address out. A request passes through a
// changing number of Railway's own machines, so "trust proxy = 1" gives the
// address of one of those (measured on the live site on 1 December 2026: one
// visitor was counted as two). Railway gives the visitor's address in
// X-Real-IP, which its public edge sets itself:
// https://docs.railway.com/networking/public-networking/specs-and-limits
//
// That header is only believed on Railway. Anywhere else, anyone could send it.
import net from "net";
import type { Express, NextFunction, Request, Response } from "express";

/** A plain address ("::ffff:1.2.3.4" becomes "1.2.3.4"), or null if it is not exactly one address. */
export function parseAddress(value: string | string[] | undefined): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  const address = mapped ?? text;
  return net.isIP(address) ? address : null;
}

/**
 * Makes `req.ip` the visitor's address for everything that follows. Without a
 * trusted header, or if it is not one valid address, Express's own answer
 * ("trust proxy") is kept. Must be added before any rate limit.
 */
export function useClientAddress(app: Express, header: string | undefined) {
  if (!header) return;
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const address = parseAddress(req.headers[header]);
    if (address) Object.defineProperty(req, "ip", { value: address, configurable: true, enumerable: true });
    next();
  });
}
