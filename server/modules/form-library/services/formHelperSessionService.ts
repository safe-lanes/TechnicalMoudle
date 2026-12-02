/**
 * Edit sessions of the SAIL Form Helper (mig 200, table work_order_form_sessions) — Stage 4.
 *
 * "Open / Edit" in the Work Order asks for a session for ONE form. The server checks the user's right, the Work
 * Order status and that nobody else has the form open, and answers with a session code. The code is handed to the
 * helper on the same PC; the helper then fetches the form and sends every Save back with that code.
 *  - the code is random (256 bit), lives only for this session and is stored only as a hash;
 *  - a save is recorded under the user who opened the session;
 *  - one editor at a time: a second Open / Edit by another user is refused while the first session is alive;
 *  - a session that is not heard from for SESSION_IDLE_MS is closed; completing or discarding the form closes it;
 *  - every save goes through the same checks as an upload (same kind of file, no macros, size, state, status).
 */
import { createHash, randomBytes } from 'crypto';
import type { WorkOrderFormSession } from '@shared/schema';
import * as woRepo from '../repositories/workOrderFormRepository';
import * as woForms from './workOrderFormService';
import { ConflictError, ForbiddenError } from '../../shared/errors';

/** A session the helper has not touched for this long is treated as closed (the helper reports every 30 seconds). */
export const SESSION_IDLE_MS = Number(process.env.FORM_HELPER_SESSION_IDLE_MS || 10 * 60 * 1000);
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');
const isAlive = (s: WorkOrderFormSession) => !s.closedAt && Date.now() - new Date(s.lastSeenAt).getTime() < SESSION_IDLE_MS;

class SessionGone extends ForbiddenError {
  constructor(message: string) { super(message, { code: 'FORM_SESSION_CLOSED' }); }
}

/** Open / Edit: start an edit session for one form. Returns the session code (shown to nobody, handed to the helper). */
export async function openSession(wofuuid: string, actor: woForms.Actor): Promise<{ token: string; fileName: string }> {
  // The same checks as any write: right installation, Work Order not submitted, form not approved.
  const info = await woForms.assertEditable(wofuuid, actor);
  const existing = await woRepo.getOpenWorkOrderFormSession(wofuuid);
  if (existing) {
    if (isAlive(existing) && existing.userUuid !== actor.userUuid) {
      throw new ConflictError(`The form is open for editing by ${existing.userName || 'another user'}. Only one person can edit a form at a time.`, { code: 'FORM_BEING_EDITED' });
    }
    await woRepo.closeWorkOrderFormSessions(wofuuid, isAlive(existing) ? 'replaced' : 'expired');
  }
  const token = randomBytes(32).toString('hex');
  try {
    await woRepo.createWorkOrderFormSession({
      workOrderFormUuid: wofuuid, tokenHash: hashOf(token), userUuid: actor.userUuid, userName: actor.name, userPosition: actor.position,
    });
  } catch (e) {
    // two people pressed Open / Edit at the same moment: the unique index lets only one session exist
    if ((e as { code?: string })?.code === '23505') throw new ConflictError('The form was just opened for editing by someone else.', { code: 'FORM_BEING_EDITED' });
    throw e;
  }
  return { token, fileName: info.fileName };
}

async function sessionOf(token: string | undefined): Promise<WorkOrderFormSession> {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) throw new SessionGone('The edit session is not valid.');
  const session = await woRepo.getWorkOrderFormSessionByTokenHash(hashOf(token));
  if (!session) throw new SessionGone('The edit session is not valid.');
  if (session.closedAt) {
    throw new SessionGone(session.closeReason === 'completed' ? 'The form was marked as completed. It can no longer be changed.'
      : session.closeReason === 'discarded' ? 'The draft was discarded in SAIL.'
      : session.closeReason === 'replaced' ? 'The form was opened again from SAIL. This window is no longer connected.'
      : 'The edit session has ended.');
  }
  if (!isAlive(session)) {
    await woRepo.closeWorkOrderFormSessions(session.workOrderFormUuid, 'expired', session.sessionUuid);
    throw new SessionGone('The edit session has expired. Open the form again from SAIL.');
  }
  return session;
}
const actorOf = (s: WorkOrderFormSession): woForms.Actor =>
  ({ userUuid: s.userUuid ?? null, name: s.userName ?? null, position: s.userPosition ?? null, role: '', userType: null, vesselId: null });

/** The helper asks what it is editing (also its sign of life). */
export async function describe(token: string | undefined) {
  const session = await sessionOf(token);
  await woRepo.touchWorkOrderFormSession(session.sessionUuid);
  const info = await woForms.assertEditable(session.workOrderFormUuid, actorOf(session));
  return { fileName: info.fileName, formName: info.formName, state: info.state, userName: session.userName ?? null };
}

/** The helper fetches the file to open: the form's current file, or the blank form. */
export async function fetchFile(token: string | undefined) {
  const session = await sessionOf(token);
  await woRepo.touchWorkOrderFormSession(session.sessionUuid);
  return woForms.download(session.workOrderFormUuid, actorOf(session));
}

/** The helper sends the file after a Save in Word or Excel. */
export async function saveFromHelper(token: string | undefined, buffer: Buffer, fileName: string) {
  const session = await sessionOf(token);
  await woRepo.touchWorkOrderFormSession(session.sessionUuid);
  const row = await woForms.saveFile(session.workOrderFormUuid, { originalname: fileName, buffer }, actorOf(session), 'helper');
  return { saved: true, saveNo: row.saveNo, state: row.state };
}

/** The helper reports that the editor was closed. */
export async function finish(token: string | undefined) {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return { finished: true };
  const session = await woRepo.getWorkOrderFormSessionByTokenHash(hashOf(token));
  if (session && !session.closedAt) await woRepo.closeWorkOrderFormSessions(session.workOrderFormUuid, 'finished', session.sessionUuid);
  return { finished: true };
}
