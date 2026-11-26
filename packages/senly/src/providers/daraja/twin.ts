import { createDarajaAdapter, type DarajaAdapter } from "./index";
import { SIMULATOR_DARAJA_SETTINGS } from "./settings";
import { createSimulatedDarajaClient } from "./simulator";
import type { SimulatorDeps } from "./simulator/fetch";

export interface DarajaTwinInput extends SimulatorDeps {
	getBaseURL?: () => string | undefined;
}

export const createDarajaTwin = (input: DarajaTwinInput): DarajaAdapter =>
	createDarajaAdapter({
		client: createSimulatedDarajaClient(input),
		settings: SIMULATOR_DARAJA_SETTINGS,
		redis: input.redis,
	});
