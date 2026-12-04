import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('defect forms have no readiness preflight', () => {
  const read = (path: string) => readFileSync(path, 'utf8');
  const form = read('client/src/pages/defects/DefectFormWizard.tsx');
  it('removes the endpoint, request, unavailable defaults and retry controls', () => {
    for (const source of [form, read('server/modules/defects/routes.ts'), read('server/modules/defects/controllers/defectFileController.ts')]) {
      expect(source).not.toContain('file-readiness');
      expect(source).not.toContain('fileReadiness');
      expect(source).not.toContain('getDefectFileReadiness');
    }
    expect(form).not.toContain('attachmentAvailability');
    expect(read('shared/defectEvidence.ts')).not.toContain('defectAttachmentAvailability');
  });
  it('keeps all section restrictions and includes session/version on last-file removal', () => {
    const dialogs = [...form.matchAll(/<DefectAttachmentDialog[\s\S]*?\/>/g)].map(match => match[0]);
    expect(dialogs).toHaveLength(3);
    expect(dialogs[0]).toContain('readOnly={isViewMode}');
    expect(dialogs[1]).toContain('readOnly={isViewMode || !isMasterRank || hasPendingExtensionRequest}');
    expect(dialogs[2]).toContain('readOnly={partALocked}');
    expect(form).toContain('currentDefect?.partAAttachments ?? [], currentDefect?.attachments ?? [], currentDefect?.partCAttachments ?? []');
    expect(form).toContain('attachmentCommit: { sessionId: attachmentSessionId, expectedUpdatedAt:');
  });
  it('removes admission probes from every user file operation but keeps scanning and sync compatibility', () => {
    for (const path of ['defectFileStaging', 'defectFileCommit', 'defectsService']) {
      const source = read(`server/modules/defects/services/${path}.ts`);
      expect(source).not.toContain('assertLocalC1UploadAvailable');
      expect(source).not.toContain('localDefectPrerequisites');
    }
    expect(read('server/modules/defects/services/defectFileStaging.ts')).toContain('await assertCleanUserUpload(');
    expect(read('server/modules/sync/defectFileReadiness.ts')).toContain('export async function defectReadiness(');
    expect(read('server/modules/sync/defectFileController.ts')).toContain('await defectFileAdminActor(req)');
    expect(read('server/modules/defects/controllers/defectFileController.ts')).toContain('await defectFileAdminActor(req)');
  });
  it('matches the pre-existing daily defect permission policy instead of enforcing a second screen gate', () => {
    const routes = read('server/modules/defects/routes.ts');
    expect(routes).not.toContain('authorizeCommit');
    expect(routes).not.toContain('authorizeMutation');
    const controller = read('server/modules/defects/controllers/defectFileController.ts');
    expect(controller).not.toContain("requirePermission('defects-active'");
    expect(controller).not.toContain('(req as any).rbac =');
  });
});
