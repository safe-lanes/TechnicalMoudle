export async function getTemplateDownloadErrorMessage(
  response: Response,
  templateType: string,
): Promise<string> {
  if (templateType !== 'components') return 'Failed to download template.';

  try {
    const payload = await response.json();
    if (typeof payload?.error === 'string' && payload.error.trim()) {
      return payload.error;
    }
  } catch {
    // Keep the existing generic message if the server did not return JSON.
  }

  return 'Failed to download template.';
}
