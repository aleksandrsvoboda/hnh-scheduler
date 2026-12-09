/**
 * The pairing code the server prints at install: everything the desktop app needs to reach the server
 * safely, in one string to paste. "NS1." + base64url(JSON {u: url, p: password, f: certificate SHA-256}).
 * The fingerprint lets the desktop trust exactly this server's self-signed certificate.
 */
export interface Pairing {
  url: string;
  password: string;
  fingerprint: string;
}

export function pairingCode(url: string, password: string, fingerprint: string): string {
  const json = JSON.stringify({ u: url, p: password, f: fingerprint });
  return 'NS1.' + Buffer.from(json, 'utf-8').toString('base64url');
}

export function parsePairingCode(code: string): Pairing {
  const c = code.trim().replace(/\s+/g, '');
  if (!c.startsWith('NS1.')) {
    throw new Error('That is not a pairing code. It starts with "NS1." and is printed by the server installer.');
  }
  let o: any;
  try {
    o = JSON.parse(Buffer.from(c.slice(4), 'base64url').toString('utf-8'));
  } catch {
    throw new Error('The pairing code is cut off or mistyped. Copy it again from the server.');
  }
  if (typeof o.u !== 'string' || !/^https:\/\/[^/]+$/.test(o.u) || typeof o.p !== 'string' || typeof o.f !== 'string') {
    throw new Error('The pairing code is cut off or mistyped. Copy it again from the server.');
  }
  return { url: o.u, password: o.p, fingerprint: o.f.toUpperCase() };
}
