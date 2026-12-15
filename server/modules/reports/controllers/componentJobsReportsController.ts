import type { Request, Response } from 'express';
import * as componentJobsReportService from '../services/componentJobsReportService';
import {
  COMPONENT_JOBS_BASIS_FILTERS,
  COMPONENT_JOBS_EQUIPMENT_SCOPES,
  type ComponentJobsBasisFilter,
  type ComponentJobsEquipmentScope,
} from '../services/componentJobsReportService';

export async function getComponentJobsReport(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string | undefined;
    if (!vesselId) {
      return res.status(400).json({ error: 'vesselId is required' });
    }

    const rawBasis = ((req.query.basis as string) || 'all').trim().toLowerCase();
    if (!COMPONENT_JOBS_BASIS_FILTERS.includes(rawBasis as ComponentJobsBasisFilter)) {
      return res.status(400).json({
        error: `Invalid basis "${rawBasis}". Allowed values: ${COMPONENT_JOBS_BASIS_FILTERS.join(', ')}`,
      });
    }

    const rawEquipmentScope = ((req.query.equipmentScope as string) || '').trim().toLowerCase();
    let equipmentScope: ComponentJobsEquipmentScope | undefined;
    if (rawEquipmentScope) {
      if (!COMPONENT_JOBS_EQUIPMENT_SCOPES.includes(rawEquipmentScope as ComponentJobsEquipmentScope)) {
        return res.status(400).json({
          error: `Invalid equipmentScope "${rawEquipmentScope}". Allowed values: ${COMPONENT_JOBS_EQUIPMENT_SCOPES.join(', ')}`,
        });
      }
      equipmentScope = rawEquipmentScope as ComponentJobsEquipmentScope;
    }

    const search = (req.query.search as string) || (req.query.component as string) || undefined;
    const department = req.query.department as string | undefined;
    const dateFrom = req.query.dateFrom as string | undefined;
    const dateTo = req.query.dateTo as string | undefined;
    const format = ((req.query.format as string) || 'json').trim().toLowerCase();
    const vesselIds = req.query.vesselIds
      ? (req.query.vesselIds as string).split(',').filter(Boolean)
      : undefined;

    const result = await componentJobsReportService.getComponentJobsReport({
      vesselId,
      basis: rawBasis as ComponentJobsBasisFilter,
      equipmentScope,
      search,
      department,
      dateFrom,
      dateTo,
      format,
      vesselIds,
    });

    if (result.type === 'excel') {
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
      return;
    }

    res.json({ rows: result.rows, summary: result.summary });
  } catch (error: any) {
    console.error('Error generating component jobs report:', error);
    res.status(500).json({ error: 'Failed to generate component jobs report', details: error.message });
  }
}
