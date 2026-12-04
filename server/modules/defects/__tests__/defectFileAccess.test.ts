import { describe, expect, it, vi, beforeEach } from 'vitest';
const mock = vi.hoisted(() => ({ mapped: vi.fn(), db: vi.fn() }));
vi.mock('../../assistant-api/masterUserRepository', () => ({ findMasterUserById: mock.mapped }));
vi.mock('../../../db', () => ({ getDb: mock.db }));
import { assertDefectFileAccess, defectFileActor, defectFileAdminActor } from '../services/defectFileAccess';
const office = { userUuid: 'fixture-user', name: 'Fixture', role: 'Sail Admin', userType: 'Office' as const, rank: 'Master', tenant: 'fixture' };
const request = () => ({
  headers: {},
  // Deliberately different from the established defect UUID, as in the shore report.
  verifiedUser: { userId: '364', role: 'Sail Admin', userType: 'Office' },
  user: { userUuid: office.userUuid, fullName: office.name, role: office.role, userType: 'Office', rank_name: 'Master' },
  rbac: { role: office.role, userType: 'Office', source: 'forwarded' },
});
beforeEach(() => { vi.clearAllMocks(); mock.mapped.mockResolvedValue(null); });
describe('normal defect identity without attachment-only prerequisites', () => {
  it('reproduces the old mapping failure but uses the established defect UUID for form attachments', async () => {
    await expect(defectFileAdminActor(request() as any)).rejects.toThrow('The user identity is not mapped in this installation.');
    mock.mapped.mockClear();
    expect(await defectFileActor(request() as any)).toMatchObject({
      userUuid: office.userUuid, name: 'Fixture', role: 'Sail Admin', userType: 'Office', rank: 'Master',
    });
    expect(mock.mapped).not.toHaveBeenCalled();
    expect(mock.db).not.toHaveBeenCalled();
  });
  it.each([null, { userType: 'Ship' }, { userType: 'Office' }])('does not require a local mapping or matching type (%j)', async mapped => {
    mock.mapped.mockResolvedValue(mapped);
    await expect(defectFileActor(request() as any)).resolves.toHaveProperty('userUuid', office.userUuid);
    expect(mock.mapped).not.toHaveBeenCalled();
  });
  it('does not fabricate an actor from raw headers or token claims when the normal context is absent', async () => {
    await expect(defectFileActor({ headers: { 'x-user-id': 'unprocessed' }, verifiedUser: request().verifiedUser } as any))
      .rejects.toMatchObject({ statusCode: 403, code: 'IDENTITY_REQUIRED' });
  });
  it('retains the original verified and mapped administrative identity contract', async () => {
    await expect(defectFileAdminActor({ headers: {}, user: request().user } as any))
      .rejects.toMatchObject({ statusCode: 403, code: 'IDENTITY_REQUIRED' });
    mock.mapped.mockResolvedValue({ userType: 'Ship' });
    await expect(defectFileAdminActor(request() as any)).rejects.toMatchObject({ statusCode: 403 });
    mock.mapped.mockResolvedValue({ userType: 'Office', fullName: 'Admin', designation: 'Master' });
    expect(await defectFileAdminActor(request() as any)).toMatchObject({ userUuid: '364', name: 'Admin', userType: 'Office' });
  });
  it.each(['Ship', 'Office'] as const)('%s attachment access never queries a vessel-assignment table', async userType => {
    await expect(assertDefectFileAccess({ ...office, userType }, 'any-vessel')).resolves.toBeUndefined();
    expect(mock.db).not.toHaveBeenCalled();
  });
  it('keeps Part A locks and non-Master C1 restrictions', async () => {
    await expect(assertDefectFileAccess(office, 'v', 'part-a', { partAAttachments: [], auditTrail: [] })).rejects.toThrow(/Part A/);
    await expect(assertDefectFileAccess({ ...office, rank: 'Chief Engineer' }, 'v', 'part-c1')).rejects.toMatchObject({ statusCode: 403 });
  });
});
