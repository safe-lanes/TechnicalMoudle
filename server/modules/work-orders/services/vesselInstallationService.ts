/**
 * Whether a vessel has its own installation (a provisioned ship server). Many vessels have none: their Work Orders
 * are worked entirely in the office. Other modules ask through this service, not through the repository.
 */
import * as reconRepo from '../repositories/workOrderReconcileRepository';

export async function vesselHasOwnInstallation(vesselId: string | null | undefined): Promise<boolean> {
  if (!vesselId) return false;
  return (await reconRepo.getProvisionedVesselIds()).includes(vesselId);
}
