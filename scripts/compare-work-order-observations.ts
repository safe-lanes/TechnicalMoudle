/**
 * Read-only shore diagnostic; never initializes the app, migrations or sync.
 * Run only in the approved shore company database context:
 * node --import tsx scripts/compare-work-order-observations.ts <vessel-uuid>
 * Redirect stdout to an access-controlled JSONL file.
 * Compares saved status/time with the current calculation only; historical
 * calculation inputs and input-based explanations are not available.
 */
import { compareWorkOrderObservations } from '../server/modules/work-orders/services/workOrderObservationComparison';

const vessel = process.argv[2];
if (!vessel || !/^[0-9a-f-]{36}$/i.test(vessel)) throw new Error('Supply the pilot vessel UUID');
try {
  const count = await compareWorkOrderObservations(vessel, async row => {
    if (!process.stdout.write(`${JSON.stringify(row)}\n`))
      await new Promise<void>(resolve => process.stdout.once('drain', resolve));
  });
  console.error(`Compared ${count} Work Orders (read only)`);
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
