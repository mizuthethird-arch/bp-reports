import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpsExports } from '../src/infrastructure/ops-exports.js';

const READY = {
  id: '6f1c2b1e-8d4a-4c3b-9e2f-1a2b3c4d5e6f',
  kind: 'orders',
  status: 'ready',
  url: 'http://127.0.0.1:8333/bp-exports/x.csv?sig=1',
  expires_at: '2026-12-09T12:15:00.000Z',
};

const getServiceToken = vi.fn(() => Promise.resolve('svc-token'));
const exportsClient = createOpsExports({ opsUrl: 'http://ops:3000', getServiceToken });
const request = { venue_id: 'venue-1', kind: 'orders', requested_by: 'staff-1', rows: [['a']] };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createOpsExports', () => {
  it('posts the rows to ops with an exports.write service token and returns the ready export', async () => {
    const fetcher = vi.fn(() => Promise.resolve(Response.json(READY, { status: 201 })));
    vi.stubGlobal('fetch', fetcher);
    expect(await exportsClient.store(request)).toEqual(READY);
    expect(getServiceToken).toHaveBeenCalledWith('exports.write');
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://ops:3000/api/v1/ops/exports');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer svc-token');
    expect(JSON.parse(String(init.body))).toEqual(request);
  });

  it('throws when ops does not store the file', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 500 }))),
    );
    await expect(exportsClient.store(request)).rejects.toThrow('ops export failed: 500');
  });

  it('throws when ops answers a body that is not a ready export', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ id: 1 }, { status: 201 }))),
    );
    await expect(exportsClient.store(request)).rejects.toThrow();
  });
});
