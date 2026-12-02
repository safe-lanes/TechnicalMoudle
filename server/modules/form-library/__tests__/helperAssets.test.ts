import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { FORM_HELPER_VERSION, formHelperInstallerTemplate, formHelperScript } from '../helper/helperAssets.generated';

const source = (name: string) => fs.readFileSync(path.resolve(__dirname, '..', 'helper', name), 'utf8').replace(/\r\n/g, '\n');

describe('SAIL Form Helper: the copies embedded in the server match the source files', () => {
  it('helper script (run "node scripts/generate-form-helper-assets.cjs" after changing it)', () => {
    expect(formHelperScript()).toBe(source('sail-form-helper.ps1'));
  });
  it('installer template', () => {
    expect(formHelperInstallerTemplate()).toBe(source('install-sail-form-helper.cmd.template'));
  });
  it('the version is read from the script', () => {
    expect(FORM_HELPER_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(source('sail-form-helper.ps1')).toContain(`# HelperVersion: ${FORM_HELPER_VERSION}`);
  });
  it('the installer has exactly one place for the server address and registers the link type for the user only', () => {
    const t = formHelperInstallerTemplate();
    expect(t.split('{{SERVER}}').length - 1).toBe(1);
    expect(t).toContain('HKCU\\Software\\Classes\\sailform');
    expect(t).not.toContain('HKLM');
  });
});
