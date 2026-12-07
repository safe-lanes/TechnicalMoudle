import type { Request, Response } from 'express';
import { z } from 'zod';
import { readDefectLog } from './defectLogReader';

const matchSchema = z.object({
  selectedVessel: z.string().optional(),
  selectedVesselName: z.string().optional(),
  selectedVesselNames: z.array(z.string()).optional(),
  search: z.string().optional(),
  periodValue: z.object({
    mode: z.enum(['yearQuarterMonth', 'dateRange']),
    year: z.number().optional(), month: z.number().optional(), quarter: z.number().optional(),
    dateFrom: z.string().optional(), dateTo: z.string().optional(),
  }).nullable().optional(),
  dueOverdue: z.string().optional(),
  timeZone: z.string(),
  locale: z.string(),
  now: z.string().datetime(),
});

export async function getDefectLogPage(req: Request, res: Response) {
  const cancellation = new AbortController();
  const onClose = () => cancellation.abort();
  res.once('close', onClose);
  try {
    const page = z.coerce.number().int().min(1).max(1_000_000).default(1).parse(req.query.page);
    const exporting = req.query.export === 'true';
    // Existing callers keep 100; explicit exports never inherit a table limit.
    const pageSize = exporting || req.query.pageSize === undefined ? 100
      : Number(z.enum(['10', '25', '50', '100']).parse(req.query.pageSize));
    const match = matchSchema.parse(JSON.parse(String(req.query.match ?? '{}')));
    // Reject unsupported browser contexts; never silently use server defaults.
    new Intl.DateTimeFormat(match.locale, { timeZone: match.timeZone }).format();
    const result = await readDefectLog({
      page, pageSize,
      vesselId: z.string().optional().parse(req.query.vesselId),
      vesselIds: z.string().optional().parse(req.query.vesselIds)?.split(',').filter(Boolean),
      match,
      signal: cancellation.signal,
    }, exporting);
    res.json(result);
  } catch (error) {
    if (cancellation.signal.aborted) return;
    if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof RangeError) {
      return res.status(400).json({ error: 'Invalid Defect Log paging request' });
    }
    console.error('Defect Log paged read failed:', error);
    return res.status(500).json({ error: 'Failed to fetch Defect Log records' });
  } finally {
    res.off('close', onClose);
  }
}
