import type { Request, Response } from 'express';
import * as equipmentReportService from '../services/equipmentReportService';

// ═══════════════════════════════════════════════════════════════
// TEMPLATE BUILDER
// ═══════════════════════════════════════════════════════════════

export async function getTemplate(req: Request, res: Response) {
  try {
    const { templateType } = req.params;
    const template = await equipmentReportService.getTemplate(templateType);
    res.json(template);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch template" });
  }
}

// ═══════════════════════════════════════════════════════════════
// CRITICAL EQUIPMENT STATUS - PREVIEW
// ═══════════════════════════════════════════════════════════════

export async function getCriticalEquipmentStatus(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string;
    const startDate = req.query.startDate as string | undefined;
    const endDate = req.query.endDate as string | undefined;
    const vesselIds = req.query.vesselIds ? (req.query.vesselIds as string).split(',').filter(Boolean) : undefined;
    if (!vesselId) {
      return res.status(400).json({ error: "vesselId is required" });
    }

    const result = await equipmentReportService.getCriticalEquipmentStatus(vesselId, startDate, endDate, vesselIds);
    res.json(result);
  } catch (error: any) {
    console.error('Error generating critical equipment report:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to generate critical equipment report'
    });
  }
}

// ═══════════════════════════════════════════════════════════════
// CRITICAL EQUIPMENT STATUS - EXCEL EXPORT
// ═══════════════════════════════════════════════════════════════

export async function exportCriticalEquipmentStatusExcel(req: Request, res: Response) {
  try {
    const { vesselId, startDate, endDate, componentFilter, departmentFilter } = req.body;

    if (!vesselId) {
      return res.status(400).json({ error: "Please select a vessel" });
    }

    const { buffer, filename } = await equipmentReportService.exportCriticalEquipmentStatusExcel(vesselId, startDate, endDate, componentFilter, departmentFilter);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error: any) {
    console.error('Error generating critical equipment Excel report:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to generate critical equipment Excel report'
    });
  }
}

// ═══════════════════════════════════════════════════════════════
// UNPLANNED/BREAKDOWN JOBS - PREVIEW
// ═══════════════════════════════════════════════════════════════

export async function getUnplannedBreakdownJobs(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string;
    const startDate = req.query.startDate as string;
    const endDate = req.query.endDate as string;
    const vesselIds = req.query.vesselIds ? (req.query.vesselIds as string).split(',').filter(Boolean) : undefined;

    if (!vesselId) {
      return res.status(400).json({ error: "vesselId is required" });
    }
    if (!startDate || !endDate) {
      return res.status(400).json({ error: "startDate and endDate are required" });
    }

    const result = await equipmentReportService.getUnplannedBreakdownJobs(vesselId, startDate, endDate, vesselIds);
    res.json(result);
  } catch (error: any) {
    console.error('Error generating unplanned/breakdown jobs report:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to generate unplanned/breakdown jobs report'
    });
  }
}

// ═══════════════════════════════════════════════════════════════
// UNPLANNED/BREAKDOWN JOBS - EXCEL EXPORT
// ═══════════════════════════════════════════════════════════════

export async function exportUnplannedBreakdownJobsExcel(req: Request, res: Response) {
  try {
    const { vesselId, startDate, endDate, componentFilter } = req.body;

    if (!vesselId) {
      return res.status(400).json({ error: "Please select a vessel" });
    }
    if (!startDate || !endDate) {
      return res.status(400).json({ error: "Please select a date range" });
    }

    const { buffer, filename } = await equipmentReportService.exportUnplannedBreakdownJobsExcel(vesselId, startDate, endDate, componentFilter);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error: any) {
    console.error('Error generating unplanned/breakdown jobs Excel report:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to generate unplanned/breakdown jobs Excel report'
    });
  }
}

// ═══════════════════════════════════════════════════════════════
// CRITICAL COMPONENTS LIST
// ═══════════════════════════════════════════════════════════════

export async function getCriticalComponentsList(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string;
    const category = req.query.category as string | undefined;
    const classItemFilter = req.query.classItem as string | undefined;
    const format = (req.query.format as string) || 'json';
    const vesselIdsRaw = req.query.vesselIds as string | undefined;
    const vesselIds = vesselIdsRaw ? vesselIdsRaw.split(',').filter(Boolean) : undefined;

    if (!vesselId) {
      return res.status(400).json({ error: "vesselId is required" });
    }

    const result = await equipmentReportService.getCriticalComponentsList(vesselId, category, classItemFilter, format, vesselIds);

    if (result.type === 'excel') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
      return;
    }

    res.json({
      components: result.components,
      summary: result.summary
    });
  } catch (error: any) {
    console.error("Error generating critical components report:", error);
    res.status(500).json({ error: "Failed to generate report", details: error.message });
  }
}

// ═══════════════════════════════════════════════════════════════
// LSA/FFA MASTER LIST
// ═══════════════════════════════════════════════════════════════

export async function getLsaFfaMasterList(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string;
    const equipmentType = req.query.equipmentType as string | undefined;
    const format = (req.query.format as string) || 'json';
    const vesselIds = req.query.vesselIds ? (req.query.vesselIds as string).split(',').filter(Boolean) : undefined;

    if (!vesselId) {
      return res.status(400).json({ error: "vesselId is required" });
    }

    const result = await equipmentReportService.getLsaFfaMasterList(vesselId, equipmentType, format, vesselIds);

    if (result.type === 'excel') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
      return;
    }

    res.json({
      components: result.components,
      summary: result.summary
    });
  } catch (error: any) {
    console.error("Error generating LSA/FFA master list report:", error);
    res.status(500).json({ error: "Failed to generate report", details: error.message });
  }
}

// ═══════════════════════════════════════════════════════════════
// LSA/FFA MAINTENANCE SCHEDULE
// ═══════════════════════════════════════════════════════════════

export async function getLsaFfaMaintenanceSchedule(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string;
    const statusFilter = req.query.status as string | undefined;
    const equipmentType = req.query.equipmentType as string | undefined;
    const format = (req.query.format as string) || 'json';
    const startDate = req.query.startDate as string | undefined;
    const endDate = req.query.endDate as string | undefined;
    const vesselIds = req.query.vesselIds ? (req.query.vesselIds as string).split(',').filter(Boolean) : undefined;

    if (!vesselId) {
      return res.status(400).json({ error: "vesselId is required" });
    }

    const result = await equipmentReportService.getLsaFfaMaintenanceSchedule(vesselId, statusFilter, equipmentType, format, startDate, endDate, vesselIds);

    if (result.type === 'excel') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
      return;
    }

    res.json({
      scheduleItems: result.scheduleItems,
      summary: result.summary
    });
  } catch (error: any) {
    console.error("Error generating LSA/FFA maintenance schedule report:", error);
    res.status(500).json({ error: "Failed to generate report", details: error.message });
  }
}

export async function getEnvironmentalEquipmentMasterList(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string;
    const format = (req.query.format as string) || 'json';
    const vesselIds = req.query.vesselIds ? (req.query.vesselIds as string).split(',').filter(Boolean) : undefined;

    if (!vesselId) {
      return res.status(400).json({ error: "vesselId is required" });
    }

    const result = await equipmentReportService.getEnvironmentalEquipmentMasterList(vesselId, format, vesselIds);

    if (result.type === 'excel') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
      return;
    }

    res.json({ components: result.components, summary: result.summary });
  } catch (error: any) {
    console.error("Error generating Environmental equipment master list:", error);
    res.status(500).json({ error: "Failed to generate Environmental equipment report", details: error.message });
  }
}

export async function getEnvironmentalEquipmentMaintenanceSchedule(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string;
    const statusFilter = req.query.status as string | undefined;
    const format = (req.query.format as string) || 'json';
    const startDate = req.query.startDate as string | undefined;
    const endDate = req.query.endDate as string | undefined;
    const vesselIds = req.query.vesselIds ? (req.query.vesselIds as string).split(',').filter(Boolean) : undefined;

    if (!vesselId) {
      return res.status(400).json({ error: "vesselId is required" });
    }

    const result = await equipmentReportService.getEnvironmentalEquipmentMaintenanceSchedule(
      vesselId, statusFilter, format, startDate, endDate, vesselIds,
    );

    if (result.type === 'excel') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
      return;
    }

    res.json({ scheduleItems: result.scheduleItems, summary: result.summary });
  } catch (error: any) {
    console.error("Error generating Environmental equipment maintenance schedule:", error);
    res.status(500).json({ error: "Failed to generate Environmental equipment maintenance report", details: error.message });
  }
}

// ═══════════════════════════════════════════════════════════════
// CLASS ITEMS MASTER LIST
// ═══════════════════════════════════════════════════════════════

export async function getClassItemsMasterList(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string;
    const componentSearch = (req.query.componentSearch as string) || (req.query.search as string) || undefined;
    const department = req.query.department as string | undefined;
    const format = (req.query.format as string) || 'json';
    const vesselIds = req.query.vesselIds ? (req.query.vesselIds as string).split(',').filter(Boolean) : undefined;

    if (!vesselId) {
      return res.status(400).json({ error: "vesselId is required" });
    }

    const result = await equipmentReportService.getClassItemsMasterList(vesselId, componentSearch, department, format, vesselIds);

    if (result.type === 'excel') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
      return;
    }

    res.json({
      rows: result.rows,
      summary: result.summary,
    });
  } catch (error: any) {
    console.error("Error generating class items master list report:", error);
    res.status(500).json({ error: "Failed to generate report", details: error.message });
  }
}

export async function getClassItemsJobsStatus(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string;
    const jobSearch = (req.query.search as string) || (req.query.jobSearch as string) || undefined;
    const department = req.query.department as string | undefined;
    const dateFrom = req.query.dateFrom as string | undefined;
    const dateTo = req.query.dateTo as string | undefined;
    const format = (req.query.format as string) || 'json';
    const vesselIds = req.query.vesselIds ? (req.query.vesselIds as string).split(',').filter(Boolean) : undefined;

    if (!vesselId) {
      return res.status(400).json({ error: "vesselId is required" });
    }

    const result = await equipmentReportService.getClassItemsJobsStatus(vesselId, jobSearch, department, dateFrom, dateTo, format, vesselIds);

    if (result.type === 'excel') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
      return;
    }

    res.json({ rows: result.rows, summary: result.summary });
  } catch (error: any) {
    console.error("Error generating class items jobs status report:", error);
    res.status(500).json({ error: "Failed to generate report", details: error.message });
  }
}

// ═══════════════════════════════════════════════════════════════
// CRITICAL EQUIPMENT SCHEDULE
// ═══════════════════════════════════════════════════════════════

export async function getCriticalEquipmentSchedule(req: Request, res: Response) {
  try {
    const vesselId = req.query.vesselId as string;
    const statusFilter = req.query.status as string | undefined;
    const category = req.query.category as string | undefined;
    const format = (req.query.format as string) || 'json';
    const startDate = req.query.startDate as string | undefined;
    const endDate = req.query.endDate as string | undefined;
    const vesselIds = req.query.vesselIds ? (req.query.vesselIds as string).split(',').filter(Boolean) : undefined;

    if (!vesselId) {
      return res.status(400).json({ error: "vesselId is required" });
    }

    const result = await equipmentReportService.getCriticalEquipmentSchedule(vesselId, statusFilter, category, format, startDate, endDate, vesselIds);

    if (result.type === 'excel') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
      return;
    }

    res.json({
      scheduleItems: result.scheduleItems,
      summary: result.summary
    });
  } catch (error: any) {
    console.error("Error generating critical equipment schedule report:", error);
    res.status(500).json({ error: "Failed to generate report", details: error.message });
  }
}
