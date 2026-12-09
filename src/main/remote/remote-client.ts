import * as https from 'https';
import * as tls from 'tls';
import { EventEmitter } from 'events';
import { RemoteServerRef } from '../types';
import { parsePairingCode } from '../pairing';

function normFp(fp: string): string {
  return fp.replace(/[^0-9a-f]/gi, '').toUpperCase();
}

/**
 * The desktop app's link to a paired server. Every request is HTTPS to that one server, trusting only
 * the certificate whose fingerprint came with the pairing code. The device token stays in the main
 * process; the window never sees it.
 *
 * Emits 'event' (channel, data) for the server's live events while `listen()` is on, and
 * 'connection' (true|false) when the event stream connects or drops.
 */
export class RemoteClient extends EventEmitter {
  private sse?: { req: import('http').ClientRequest };
  private retry?: NodeJS.Timeout;
  private listening = false;

  constructor(private ref: RemoteServerRef) {
    super();
  }

  get server(): RemoteServerRef {
    return this.ref;
  }

  /** Connects with the code, checks the certificate against it, signs in. Returns the reference to store. */
  static async pair(code: string, device: string): Promise<RemoteServerRef> {
    const p = parsePairingCode(code);
    const u = new URL(p.url);
    // Fetch the certificate without sending anything, and compare it with the code before trusting it.
    const certPem = await new Promise<string>((resolve, reject) => {
      // autoSelectFamily: "localhost" is ::1 first on Windows; try IPv4 too, as browsers do.
      const sock = tls.connect({ host: u.hostname, port: Number(u.port || 443), servername: undefined, rejectUnauthorized: false, timeout: 10000, autoSelectFamily: true } as tls.ConnectionOptions, () => {
        const cert = sock.getPeerX509Certificate();
        sock.end();
        if (!cert) {
          reject(new Error('The server sent no certificate.'));
          return;
        }
        if (normFp(cert.fingerprint256) !== normFp(p.fingerprint)) {
          reject(new Error('The server at that address is not the one in the pairing code (its certificate differs). Nothing was sent.'));
          return;
        }
        resolve(cert.toString());
      });
      sock.on('timeout', () => sock.destroy(new Error(`No answer from ${u.host}. Is the server running, and is port ${u.port} open?`)));
      sock.on('error', (e) => reject(new Error(`Could not reach ${u.host}: ${e.message}`)));
    });
    const ref: RemoteServerRef = { url: p.url, fingerprint: p.fingerprint, certPem, token: '', view: 'server' };
    const client = new RemoteClient(ref);
    const r = await client.request('POST', '/api/login', { password: p.password, device });
    if (!r.token) {
      throw new Error('The server did not accept the pairing code. Make a new one on the server.');
    }
    ref.token = r.token;
    return ref;
  }

  private options(method: string, pathname: string, extra: Record<string, string> = {}): https.RequestOptions & { autoSelectFamily?: boolean } {
    const u = new URL(this.ref.url);
    const want = normFp(this.ref.fingerprint);
    return {
      host: u.hostname,
      port: Number(u.port || 443),
      path: pathname,
      method,
      autoSelectFamily: true,
      ca: [this.ref.certPem],
      // The certificate is self-signed for "localhost": trust it by fingerprint, not by name.
      checkServerIdentity: (_host, cert) => normFp(cert.fingerprint256) === want
        ? undefined
        : new Error('The server certificate changed. Pair again with a new code from the server.'),
      headers: {
        ...(this.ref.token ? { Authorization: `Bearer ${this.ref.token}` } : {}),
        ...extra,
      },
    };
  }

  request(method: string, pathname: string, body?: unknown, timeoutMs = 60000): Promise<any> {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const req = https.request(this.options(method, pathname, data ? {
        'Content-Type': 'application/json',
        'Content-Length': String(data.length),
      } : {}), (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          let parsed: any = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = { error: text.slice(0, 200) };
          }
          if ((res.statusCode ?? 500) >= 400) {
            const msg = res.statusCode === 401 && pathname !== '/api/login'
              ? 'The server signed this PC out (its password was changed). Pair again with a new code.'
              : parsed?.error || `Server answered ${res.statusCode}`;
            const err: any = new Error(msg);
            err.status = res.statusCode;
            reject(err);
          } else {
            resolve(parsed);
          }
        });
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error('The server did not answer in time.')));
      req.on('error', (e) => reject(e.message?.startsWith('The server') ? e : new Error(`Could not reach the server: ${e.message}`)));
      req.end(data);
    });
  }

  async invoke(channel: string, args: unknown[]): Promise<unknown> {
    const r = await this.request('POST', '/api/invoke', { channel, args });
    return r?.result;
  }

  /** Follows the server's event stream, reconnecting after drops. */
  listen(): void {
    this.listening = true;
    this.connectEvents();
  }

  stop(): void {
    this.listening = false;
    if (this.retry) clearTimeout(this.retry);
    this.sse?.req.destroy();
    this.sse = undefined;
  }

  private connectEvents(): void {
    if (!this.listening) return;
    const req = https.request(this.options('GET', '/api/events', { Accept: 'text/event-stream' }), (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        this.emit('connection', false);
        this.scheduleReconnect();
        return;
      }
      this.emit('connection', true);
      let buf = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk: string) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = block.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('\n');
          if (!data) continue;
          try {
            const m = JSON.parse(data);
            this.emit('event', m.channel, m.data);
          } catch {
            // ignore a malformed event
          }
        }
      });
      res.on('end', () => {
        this.emit('connection', false);
        this.scheduleReconnect();
      });
    });
    req.on('error', () => {
      this.emit('connection', false);
      this.scheduleReconnect();
    });
    req.end();
    this.sse = { req };
  }

  private scheduleReconnect(): void {
    if (!this.listening || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.connectEvents();
    }, 5000);
  }
}
