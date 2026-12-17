import { DeltaTimeStrategy, Ingestion } from "@senlys/ingestion";

import { billing } from "./billing";

const charging = Ingestion({ billing })
	.strategy(new DeltaTimeStrategy(() => Date.now()))
	.ingest("charger.milliseconds");

export async function chargeVehicle(
	driverId: string,
	charge: () => Promise<void>,
) {
	const stop = charging.client({ externalCustomerId: driverId })();
	await charge();
	return stop();
}
