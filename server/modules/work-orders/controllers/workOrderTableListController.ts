import { workOrderPageQuery } from '@shared/workOrdersPagination';
import { validateWorkOrderRead } from './workOrderPagingController';
import { readWorkOrderTablePage } from '../services/workOrderTableListService';

// Reuse the existing paging input contract and error formatting only. Access
// middleware remains the same as the current main list; no new access gate.
export const tableListPage = validateWorkOrderRead(async (req, res) => {
  const query = workOrderPageQuery.parse(req.query);
  return res.json({ success: true, data: await readWorkOrderTablePage(query) });
});
