import { createMpesaAdapter, type MpesaAdapter } from "./index";
import type { DarajaSettings } from "./settings";
import { createSimulatedDarajaClient } from "./simulator";
import type { SimulatorDeps } from "./simulator/fetch";

export interface MpesaTwinInput extends SimulatorDeps {
	settings: DarajaSettings;
	getBaseURL?: () => string | undefined;
}

export const createMpesaTwin = (input: MpesaTwinInput): MpesaAdapter =>
	createMpesaAdapter({
		client: createSimulatedDarajaClient(input),
		settings: input.settings,
		ports: ["collect", "refund", "payout"],
	});
