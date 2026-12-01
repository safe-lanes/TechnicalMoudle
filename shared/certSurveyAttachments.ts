/** Legacy JSON is retained verbatim; uploadReceipt is transport-only. */
export interface LegacyCertSurveyAttachment {
  id: string;
  name: string;
  type: string;
  size: number;
  data: string;
  uploadedAt: string;
  [key: string]: unknown;
}
export interface ExternalCertSurveyAttachment {
  storageVersion: 1;
  id: string;
  name: string;
  type: 'application/pdf' | 'image/jpeg' | 'image/png';
  size: number;
  uploadedAt: string;
  fileKey: string;
  backend: 'local';
  sha256: string;
  uploadReceipt?: string;
  data?: never;
}
export type CertSurveyAttachment = LegacyCertSurveyAttachment | ExternalCertSurveyAttachment;
export type AttachmentKind = 'certificate' | 'survey';
export const ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const UPLOAD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isExternalAttachment(value: unknown): value is ExternalCertSurveyAttachment {
  return !!value && typeof value === 'object' && (value as ExternalCertSurveyAttachment).storageVersion === 1;
}
export function attachmentTable(kind: AttachmentKind) {
  return kind === 'certificate' ? 'vessel_certificate_data' : 'vessel_survey_data';
}
export function attachmentFolder(kind: AttachmentKind) {
  return kind === 'certificate' ? 'certificate-files' : 'survey-files';
}
export function parseAttachmentKey(key: string) {
  const parts = key.split('/');
  const match = /^([0-9a-f-]+)\.(pdf|jpg|png)$/i.exec(parts[2] ?? '');
  if (parts.length !== 3 || !UUID_PATTERN.test(parts[0]) || !UUID_PATTERN.test(parts[1]) ||
      !match || !UUID_PATTERN.test(match[1])) throw new Error('Invalid attachment key');
  return { vesselId: parts[0], rowUuid: parts[1], attachmentId: match[1], extension: match[2].toLowerCase() };
}
