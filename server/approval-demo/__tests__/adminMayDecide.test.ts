/**
 * 19-Nov-2026 — ApprovalCard.adminMayDecide: a card may let a host admin decide the active step in
 * place of its assigned approvers. Cards without the hook keep the narrow rule (stuck steps only).
 * Uses the demo card + in-memory repository.
 */
import { describe, it, expect } from 'vitest';
import { ApprovalEngine, CardRegistry } from '../../modules/approval-engine';
import type { ApprovalCard, EngineCtx, Scope, WorkflowDefInput } from '../../modules/approval-engine';
import { makeDemoCard, DEMO_ROLES } from '../demoCard';
import { InMemoryProvider } from './inMemoryRepository';

const SCOPE: Scope = { moduleId: 'demo', screenId: 'demo-requests', actionId: '' };
const office = (userId: string): EngineCtx => ({ tenantId: 'default', actor: { userId, role: 'Admin', userType: 'Office' } });
const adminAs = (role: string): EngineCtx => ({ tenantId: 'default', actor: { userId: `sys-${role}`, role, userType: 'Office', isAdmin: true } });
const label = (id: string) => DEMO_ROLES.find((r) => r.roleId === id)?.roleLabel ?? id;

function wf(steps: Array<{ roles: string[]; rule: 'all' | 'any' }>): WorkflowDefInput {
  const nodes = steps.map((s, i) => ({
    key: `step-${i + 1}`, type: 'approval-step' as const, label: `Step ${i + 1}`, ordinal: i,
    quorum: { rule: s.rule }, slots: s.roles.map((r) => ({ roleId: r, roleLabel: label(r) })),
  }));
  const all = [...nodes, { key: 'end', type: 'end' as const, label: 'End', ordinal: nodes.length }];
  return { scope: SCOPE, classification: 'normal', mode: 'simple', label: 'admin decide test', nodes: all, edges: all.slice(0, -1).map((n, i) => ({ from: n.key, to: all[i + 1].key })) };
}

function boot(overrides: Partial<ApprovalCard>) {
  const { card, recorder } = makeDemoCard(overrides);
  const registry = new CardRegistry();
  registry.register(card);
  const provider = new InMemoryProvider();
  return { engine: new ApprovalEngine({ registry, provider }), provider, recorder };
}
const TWO_ROLES_ALL = wf([{ roles: ['demo-role-reviewer', 'demo-role-manager'], rule: 'all' }]);

describe('card.adminMayDecide', () => {
  it('without the hook: an admin cannot decide a step that has approvers (403)', async () => {
    const { engine } = boot({});
    await engine.saveWorkflow(office('admin'), TWO_ROLES_ALL);
    const r: any = await engine.submit(office('crew'), { scope: SCOPE, subjectRef: 'A-1', subject: {} });
    await expect(engine.decide(adminAs('Sail Admin'), r.requuid, { decision: 'approve' }))
      .rejects.toMatchObject({ statusCode: 403, code: 'NOT_YOUR_TURN' });
  });

  it('with the hook: approve completes an ALL step although a role never acted; recorded as an override', async () => {
    const { engine, provider, recorder } = boot({ async adminMayDecide(_c, info) { return info.actor.role === 'Sail Admin'; } });
    await engine.saveWorkflow(office('admin'), TWO_ROLES_ALL);
    const r: any = await engine.submit(office('crew'), { scope: SCOPE, subjectRef: 'A-2', subject: {} });
    expect((await engine.decide(office('user-rev-1'), r.requuid, { decision: 'approve' })).requestStatus).toBe('pending');
    const d = await engine.decide(adminAs('Sail Admin'), r.requuid, { decision: 'approve', remarks: 'manager on leave' });
    expect(d.requestStatus).toBe('approved');
    const slots = await provider.forTenant('default').getSlots(r.requuid);
    const mgr = slots.find((s) => s.roleId === 'demo-role-manager')!;
    expect(mgr.status).toBe('approved');
    expect(mgr.decidedBy).toBe('sys-Sail Admin');
    expect(mgr.remarks).toMatch(/^\[ADMIN OVERRIDE — Sail Admin; decided in place of the assigned approvers\] manager on leave$/);
    expect(slots.find((s) => s.roleId === 'demo-role-reviewer')!.decidedBy).toBe('user-rev-1');
    expect(recorder.decisions).toHaveLength(1);
    expect(recorder.decisions[0].outcome).toBe('approved');
  });

  it('with the hook: nobody acted yet → one approved slot, the rest superseded, step complete', async () => {
    const { engine, provider } = boot({ async adminMayDecide() { return true; } });
    await engine.saveWorkflow(office('admin'), TWO_ROLES_ALL);
    const r: any = await engine.submit(office('crew'), { scope: SCOPE, subjectRef: 'A-3', subject: {} });
    expect((await engine.decide(adminAs('Sail Admin'), r.requuid, { decision: 'approve' })).requestStatus).toBe('approved');
    const statuses = (await provider.forTenant('default').getSlots(r.requuid)).map((s) => s.status).sort();
    expect(statuses).toEqual(['approved', 'superseded']);
  });

  it('with the hook: only the active step is completed; the next step still needs its approvers', async () => {
    const { engine } = boot({ async adminMayDecide() { return true; } });
    await engine.saveWorkflow(office('admin'), wf([
      { roles: ['demo-role-reviewer', 'demo-role-manager'], rule: 'all' },
      { roles: ['demo-role-director'], rule: 'any' },
    ]));
    const r: any = await engine.submit(office('crew'), { scope: SCOPE, subjectRef: 'A-4', subject: {} });
    const d = await engine.decide(adminAs('Sail Admin'), r.requuid, { decision: 'approve' });
    expect(d.requestStatus).toBe('pending');
    expect(d.activatedNodeKey).toBe('step-2');
  });

  it('with the hook: reject returns the request', async () => {
    const { engine, recorder } = boot({ async adminMayDecide() { return true; } });
    await engine.saveWorkflow(office('admin'), TWO_ROLES_ALL);
    const r: any = await engine.submit(office('crew'), { scope: SCOPE, subjectRef: 'A-5', subject: {} });
    expect((await engine.decide(adminAs('Sail Admin'), r.requuid, { decision: 'reject', remarks: 'redo' })).requestStatus).toBe('returned');
    expect(recorder.decisions[0].outcome).toBe('returned');
  });

  it('the hook says no (other admin role) → 403; a non-admin is never asked', async () => {
    let asked = 0;
    const { engine } = boot({ async adminMayDecide(_c, info) { asked++; return info.actor.role === 'Sail Admin'; } });
    await engine.saveWorkflow(office('admin'), TWO_ROLES_ALL);
    const r: any = await engine.submit(office('crew'), { scope: SCOPE, subjectRef: 'A-6', subject: {} });
    await expect(engine.decide(adminAs('PMS Admin'), r.requuid, { decision: 'approve' })).rejects.toMatchObject({ statusCode: 403 });
    expect(asked).toBe(1);
    await expect(engine.decide(office('somebody-else'), r.requuid, { decision: 'approve' })).rejects.toMatchObject({ statusCode: 403 });
    expect(asked).toBe(1);
  });
});
