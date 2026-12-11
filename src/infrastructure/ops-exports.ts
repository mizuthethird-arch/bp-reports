import { z } from 'zod';

const TIMEOUT_MS = 10_000;

const readySchema = z.object({
  id: z.string(),
  kind: z.string(),
  status: z.literal('ready'),
  url: z.string(),
  expires_at: z.string(),
});

export type ExportReady = z.infer<typeof readySchema>;

export interface OpsExportRequest {
  venue_id: string;
  kind: string;
  requested_by: string;
  rows: string[][];
}

export interface OpsExports {
  store(request: OpsExportRequest): Promise<ExportReady>;
}

export interface OpsExportsOptions {
  opsUrl: string;
  getServiceToken: (scope: string) => Promise<string>;
}

/** Hands the rows of an export to bp-ops, which stores the CSV and signs its download link. */
export function createOpsExports(options: OpsExportsOptions): OpsExports {
  return {
    async store(request) {
      const token = await options.getServiceToken('exports.write');
      const response = await fetch(`${options.opsUrl}/api/v1/ops/exports`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status !== 201) throw new Error(`ops export failed: ${String(response.status)}`);
      return readySchema.parse(await response.json());
    },
  };
}
