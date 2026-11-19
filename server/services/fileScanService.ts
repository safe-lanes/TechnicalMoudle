import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

/** Upload gate only. Never call from storage readers, sync or provisioning. */
export type ScanRejectReason =
  | 'INFECTED' | 'NOT_CLEAN' | 'SCANNER_ERROR' | 'SCANNER_TIMEOUT'
  | 'SCANNER_UNAVAILABLE' | 'SCANNER_NOT_CONFIGURED';
export type ScanVerdict = { result: 'clean' } | { result: 'rejected'; reason: ScanRejectReason };
export type ScanSummary = {
  result: 'clean' | 'rejected' | 'unavailable' | 'skipped';
  scanRef: string;
  durationMs: number;
};
type ScanContext = { scanRef: string; startedAt: number };
export type ScanResult = ScanVerdict & { scanRef: string; durationMs: number };
export interface ScanInput {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  context: { route: string; module: string };
  signal?: AbortSignal;
  /** Internal correlation only; never read from an upload request. */
  scanContext?: ScanContext;
}

const unavailableMessage = 'File safety check is temporarily unavailable. Please try again later.';
const rejectedMessage = 'This file could not be verified as safe and was not saved.';
const MAX_RESPONSE_BYTES = 16 * 1024;

export class FileScanError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(readonly reason: ScanRejectReason, readonly scan?: ScanSummary) {
    const rejected = reason === 'INFECTED' || reason === 'NOT_CLEAN';
    super(rejected ? rejectedMessage : unavailableMessage);
    this.name = 'FileScanError';
    this.statusCode = rejected ? 422 : 503;
    this.code = rejected ? 'FILE_REJECTED_BY_SCAN' : 'FILE_SCAN_UNAVAILABLE';
  }
}

function newScanContext(): ScanContext {
  return { scanRef: `scn_${randomUUID()}`, startedAt: performance.now() };
}
function scanSummary(context: ScanContext, result: ScanSummary['result']): ScanSummary {
  return { result, scanRef: context.scanRef,
    durationMs: Math.max(0, Math.round(performance.now() - context.startedAt)) };
}
function publicResult(verdict: ScanVerdict): ScanSummary['result'] {
  return verdict.result === 'clean' ? 'clean' :
    verdict.reason === 'INFECTED' || verdict.reason === 'NOT_CLEAN' ? 'rejected' : 'unavailable';
}
const logScanEvent = (event: Record<string, unknown>) => console.info(JSON.stringify(event));
function logScanOutcome(log: (event: Record<string, unknown>) => void, input: ScanInput,
  summary: ScanSummary, reason?: ScanRejectReason) {
  // Only application-owned fields; no upstream bodies, names, IDs or credentials.
  try { log({ event: 'file-scan', route: input.context.route, module: input.context.module,
    size: input.buffer.length, ...summary, ...(reason ? { reason } : {}) }); }
  catch { /* Operational logging must not alter the upload decision. */ }
}

/**
 * Exact synchronous shape observed from the company UAT endpoint.
 * Unknown/partial/multiple-file replies never approve a single upload.
 * Live EICAR acceptance is still a rollout blocker; this validates the reply,
 * it cannot establish that the upstream scanner actually detected malware.
 */
export function interpretScanResponse(body: unknown, fileName: string): ScanVerdict {
  const value = body as any;
  if (!value || value.status !== true || value.message !== 'Virus Scan Completed!' ||
      !Array.isArray(value.data?.infectedFile) || !Array.isArray(value.data?.nonInfectedFiles)) {
    return { result: 'rejected', reason: 'SCANNER_ERROR' };
  }
  if (value.data.infectedFile.length) return { result: 'rejected', reason: 'INFECTED' };
  if (value.data.nonInfectedFiles.length === 1 && value.data.nonInfectedFiles[0] === fileName) {
    return { result: 'clean' };
  }
  return { result: 'rejected', reason: 'NOT_CLEAN' };
}

/** Bounded per-process admission; waiting requests share their scan deadline. */
function scanSlots() {
  let active = 0;
  const queue: Array<() => void> = [];
  return async (signal: AbortSignal): Promise<() => void> => {
    if (signal.aborted) throw new Error('Scan cancelled');
    if (active >= 3) {
      if (queue.length >= 12) throw new Error('Scan queue full');
      await new Promise<void>((resolve, reject) => {
        const wake = () => { signal.removeEventListener('abort', cancel); resolve(); };
        const cancel = () => {
          const index = queue.indexOf(wake);
          if (index >= 0) queue.splice(index, 1);
          reject(new Error('Scan cancelled'));
        };
        queue.push(wake);
        signal.addEventListener('abort', cancel, { once: true });
      });
    } else active++;
    return () => {
      const next = queue.shift();
      if (next) next(); else active--;
    };
  };
}

interface Dependencies {
  env: () => Record<string, string | undefined>;
  fetch: typeof fetch;
  log: (event: Record<string, unknown>) => void;
}

export function createFileScanner(deps: Dependencies) {
  const acquire = scanSlots();
  return async (input: ScanInput): Promise<ScanResult> => {
    const context = input.scanContext ?? newScanContext();
    let verdict: ScanVerdict = { result: 'rejected', reason: 'SCANNER_NOT_CONFIGURED' };
    let release: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    input.signal?.addEventListener('abort', cancel, { once: true });
    if (input.signal?.aborted) cancel();
    try {
      const env = deps.env();
      const timeout = Number(env.SCAN_TIMEOUT_MS ?? 30_000);
      const url = new URL(env.SCAN_API_URL ?? '');
      if (url.protocol !== 'https:' || url.username || url.password ||
          !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120_000) {
        throw new Error('Invalid scan configuration');
      }
      timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
      verdict = { result: 'rejected', reason: 'SCANNER_UNAVAILABLE' };
      release = await acquire(controller.signal);
      if (controller.signal.aborted) throw new Error('Scan cancelled');
      const form = new FormData();
      form.append('files', new Blob([new Uint8Array(input.buffer)], { type: input.mimeType }), input.fileName);
      // Authentication is deliberately not guessed. Add the agreed header only
      // after the scanner team confirms its contract; current UAT uses none.
      if (env.SCAN_API_KEY) {
        verdict = { result: 'rejected', reason: 'SCANNER_NOT_CONFIGURED' };
        throw new Error('Scanner authentication contract not configured');
      }
      const response = await deps.fetch(url.href, {
        method: 'POST', body: form, signal: controller.signal, redirect: 'error',
      });
      verdict = { result: 'rejected', reason: 'SCANNER_ERROR' };
      if (response.status !== 200 || !response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
        await response.body?.cancel();
      } else {
        const reader = response.body?.getReader();
        if (reader) {
          const chunks: Uint8Array[] = [];
          let length = 0;
          try {
            while (true) {
              const chunk = await reader.read();
              if (chunk.done) break;
              length += chunk.value.length;
              if (length > MAX_RESPONSE_BYTES) {
                await reader.cancel();
                throw new Error('Scanner response too large');
              }
              chunks.push(chunk.value);
            }
            verdict = interpretScanResponse(JSON.parse(Buffer.concat(chunks).toString('utf8')), input.fileName);
          } finally { reader.releaseLock(); }
        }
      }
      // No automatic retry until the scanner team confirms repeat-call safety.
    } catch {
      if (timedOut) verdict = { result: 'rejected', reason: 'SCANNER_TIMEOUT' };
      else if (controller.signal.aborted) verdict = { result: 'rejected', reason: 'SCANNER_UNAVAILABLE' };
    } finally {
      if (timer) clearTimeout(timer);
      release?.();
      input.signal?.removeEventListener('abort', cancel);
    }
    const summary = scanSummary(context, publicResult(verdict));
    logScanOutcome(deps.log, input, summary, verdict.result === 'rejected' ? verdict.reason : undefined);
    return { ...verdict, scanRef: summary.scanRef, durationMs: summary.durationMs };
  };
}

export const scanFile = createFileScanner({
  env: () => process.env,
  fetch: (...args) => globalThis.fetch(...args),
  log: logScanEvent,
});

export async function assertCleanUserUpload(input: ScanInput): Promise<ScanSummary> {
  const context = newScanContext();
  let ship: boolean;
  try {
    ship = await (await import('../modules/sync/syncRole')).isShipInstance();
    if (typeof ship !== 'boolean') throw new Error('Installation role unavailable');
  } catch {
    const summary = scanSummary(context, 'unavailable');
    logScanOutcome(logScanEvent, input, summary, 'SCANNER_UNAVAILABLE');
    throw new FileScanError('SCANNER_UNAVAILABLE', summary);
  }
  if (ship === true) {
    const summary = scanSummary(context, 'skipped');
    logScanOutcome(logScanEvent, input, summary);
    return summary;
  }
  const verdict = await scanFile({ ...input, scanContext: context });
  const summary: ScanSummary = { result: publicResult(verdict),
    scanRef: verdict.scanRef, durationMs: verdict.durationMs };
  if (verdict.result !== 'clean') throw new FileScanError(verdict.reason, summary);
  return summary;
}
