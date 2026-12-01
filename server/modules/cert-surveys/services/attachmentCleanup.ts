import { productionDependencies } from './attachmentService';
import type { AttachmentDependencies } from './attachmentService';
import type { RecordIdentity } from './attachmentStorage';

/** Only locally issued receipt metadata supplies candidates; never enumerate attachment bytes. */
export async function cleanupUnsavedAttachments(deps: AttachmentDependencies = productionDependencies) {
  const origin = await deps.origin();
  let removed = 0;
  for (const token of await deps.store.receiptTokens(origin)) {
    try {
      const candidate = await deps.store.receipt(origin, token);
      if (candidate.committed || candidate.expiresAt > deps.now()) continue;
      const identity: RecordIdentity = { kind: candidate.kind, vesselId: candidate.vesselId, masterId: candidate.masterId };
      await deps.transaction(identity, async tx => {
        await tx.lockReceipt(token);
        const receipt = await deps.store.receipt(origin, token);
        if (receipt.committed || receipt.expiresAt > deps.now() ||
            receipt.instanceId !== origin.instanceId || receipt.tenant !== origin.tenant ||
            receipt.descriptor.fileKey !== candidate.descriptor.fileKey) return;
        if (await tx.referenced(receipt.descriptor.fileKey)) return;
        await deps.store.remove(receipt.kind, receipt.descriptor.fileKey);
        await deps.store.removeReceipt(origin, token);
        removed++;
      });
    } catch { /* Fail closed: uncertain metadata/references must never cause deletion. */ }
  }
  return removed;
}
