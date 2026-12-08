/**
 * View-only tickets of the SAIL Form Helper (8-Dec-2026, tester round 1: "View" a form without downloading it).
 *
 * "View" in SAIL asks for a ticket for ONE file the signed-in user is allowed to read (a Work Order form, a Forms
 * Master revision, or the Job's copy of a form). The ticket code is handed to the helper on the same PC; the helper
 * fetches the file once and opens it READ-ONLY in Word or Excel. Nothing can be sent back with a view ticket.
 *  - the user's right to read the file is checked when the ticket is made AND again when the file is fetched;
 *  - the code is random (256 bit), kept only as a hash, lives VIEW_TICKET_MS and belongs to the company it was
 *    made for (a ticket of one company is unknown under another company);
 *  - tickets live in this server process only (the server runs as a single process). A restart drops them: the
 *    user presses View again. No table, nothing is synced.
 * An edit session (formHelperSessionService) is a different thing and is not touched by a view.
 */
import { createHash, randomBytes } from 'crypto';
import { ForbiddenError, ValidationError } from '../../shared/errors';

export const VIEW_TICKET_MS = Number(process.env.FORM_HELPER_VIEW_TICKET_MS || 10 * 60 * 1000);
const MAX_TICKETS = 2000;

type Loaded = { buffer: Buffer; fileName: string; contentType: string };
interface Ticket { tenant: string; expiresAt: number; fileName: string; load: () => Promise<Loaded> }

const tickets = new Map<string, Ticket>();
const hashOf = (code: string) => createHash('sha256').update(code).digest('hex');

class TicketGone extends ForbiddenError {
  constructor() { super('The view link is no longer valid. Press View again in SAIL.', { code: 'FORM_VIEW_TICKET_INVALID' }); }
}

/** The name the helper stores the file under: plain characters only, Word or Excel only. */
export function viewFileName(fileName: string): string {
  const clean = String(fileName || '').replace(/[^A-Za-z0-9 ._()\-]/g, '_').replace(/^[ .]+/, '').slice(-150);
  if (!/\.(docx|xlsx)$/i.test(clean)) throw new ValidationError('Only Word and Excel forms can be opened with View.', { code: 'FORM_VIEW_KIND' });
  return clean.replace(/\.(DOCX|XLSX)$/, (ext) => ext.toLowerCase());
}

function sweep(now: number) {
  tickets.forEach((t, key) => { if (t.expiresAt <= now) tickets.delete(key); });
  // Never grows without limit: drop the oldest when a flood of View presses arrives.
  while (tickets.size >= MAX_TICKETS) { const first = tickets.keys().next().value; if (first === undefined) break; tickets.delete(first); }
}

/**
 * Makes a ticket. `load` reads the file with the user's own right (it is run now, so a user who may not read the
 * file gets no ticket, and again at fetch time).
 */
export async function openViewTicket(tenant: string, load: () => Promise<Loaded>): Promise<{ token: string; fileName: string }> {
  const first = await load();
  const fileName = viewFileName(first.fileName);
  const now = Date.now();
  sweep(now);
  const token = randomBytes(32).toString('hex');
  tickets.set(hashOf(token), { tenant, expiresAt: now + VIEW_TICKET_MS, fileName, load });
  return { token, fileName };
}

function ticketOf(token: string | undefined, tenant: string): Ticket {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) throw new TicketGone();
  const ticket = tickets.get(hashOf(token));
  if (!ticket || ticket.tenant !== tenant) throw new TicketGone();
  if (ticket.expiresAt <= Date.now()) { tickets.delete(hashOf(token)); throw new TicketGone(); }
  return ticket;
}

/** The helper asks what it is about to show. */
export function describeView(token: string | undefined, tenant: string): { fileName: string; mode: 'view' } {
  return { fileName: ticketOf(token, tenant).fileName, mode: 'view' };
}

/** The helper fetches the file to show. */
export async function fetchViewFile(token: string | undefined, tenant: string): Promise<{ buffer: Buffer; contentType: string }> {
  const ticket = ticketOf(token, tenant);
  const { buffer, contentType } = await ticket.load();
  return { buffer, contentType };
}
