import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { dialogModule, elements, legacy } from './fixtures/privateAttachmentFakes';

describe('storage-only frontend and date regression contracts', () => {
  it.each(['CertificatesPage', 'SurveysPage'])('%s keeps legacy callback/permissions/date mutation behavior and integrates private orchestration', page => {
    const source = readFileSync(`client/src/pages/cert-surveys/${page}.tsx`, 'utf8');
    const start = source.indexOf('const handleAttachmentsChange =');
    const end = source.indexOf('const handleCellEditingStopped', start);
    const declaration = source.slice(start, end);
    const cert = page === 'CertificatesPage';
    const row = { id: 'v::m', vesselId: 'v', masterId: 'm', attachments: [legacy] };
    const mutate = vi.fn(), setSelected = vi.fn();
    const run = (allowed: boolean) => {
      const state = cert ? {
        canEditCert: allowed, selectedCertificate: row, getCertificateApiId: () => 'v::m',
        updateCertificateMutation: { mutate }, setSelectedCertificate: setSelected,
      } : { canEditSurvey: allowed, selectedSurvey: row, updateSurveyMutation: { mutate }, setSelectedSurvey: setSelected };
      const code = transformSync(declaration + '\nexports.run=handleAttachmentsChange;', { loader: 'ts', format: 'cjs' }).code;
      const exports: any = {};
      new Function('exports', 'useCallback', ...Object.keys(state), code)(exports, (fn: any) => fn, ...Object.values(state));
      exports.run([legacy]);
    };
    run(true);
    expect(mutate).toHaveBeenCalledWith({ id: 'v::m', updates: { attachments: [legacy] } });
    mutate.mockClear(); run(false); expect(mutate).not.toHaveBeenCalled();
    expect(source).toContain('privateFiles={privateFiles}');
    expect(source).toContain('privateQueue={attachmentQueue.current}');
    expect(source).toContain("attachments?.length || 0");
    expect(source).not.toContain('readOnly={!canEdit');
  });
  it('shared legacy dialog renders and Done closes without upload/save/network; no new save prompt', () => {
    const module = dialogModule();
    const onOpenChange = vi.fn(), onAttachmentsChange = vi.fn();
    const tree = module.FileAttachmentDialog({ open: true, attachments: [legacy], onOpenChange, onAttachmentsChange });
    elements(tree).find(el => el.props?.['data-testid'] === 'button-close-attachment-dialog').props.onClick();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onAttachmentsChange).not.toHaveBeenCalled();
    expect(module.fetch).not.toHaveBeenCalled();
    const source = readFileSync('client/src/components/FileAttachmentDialog.tsx', 'utf8');
    expect(source).not.toContain('Save attachments');
    expect(source).toContain('const refusal = canRemove?.(attachment);');
  });
  it.each(['certificate', 'survey'])('%s loads attachment dependencies only for attachment writes, not date/list reads', kind => {
    const source = readFileSync(`server/modules/cert-surveys/services/${kind}Service.ts`, 'utf8');
    expect(source).toContain("await import('./attachmentService')");
    expect(source).not.toMatch(/^import .*attachmentService/m);
    expect(source).toContain('attachments !== undefined');
  });
});
