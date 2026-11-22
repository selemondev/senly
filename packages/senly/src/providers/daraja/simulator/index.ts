import { createDarajaClient } from "../client";
import { SIMULATOR_DARAJA_SETTINGS } from "../settings";
import type { DarajaClient } from "../types";
import { createSimulatorFetch, type SimulatorDeps } from "./fetch";

export {
	deliverToSenly,
	drainDeliveries,
	isSimulatorRequest,
	markSimulatorRequest,
	pendingDeliveryCount,
	SIMULATOR_SOURCE_IP,
	type SimulatorDeliver,
} from "./deliver";
export { simulatePaybill } from "./fetch";
export {
	decideOutcome,
	OUTCOME_RESULT_CODES,
	TEST_PHONE_OUTCOMES,
} from "./outcomes";

const SIMULATOR_TUNNEL_URL = "http://test-clock.senly.internal";

export const createSimulatedDarajaClient = (
	deps: SimulatorDeps & { getBaseURL?: () => string | undefined },
): DarajaClient =>
	createDarajaClient({
		fetch: createSimulatorFetch(deps),
		getBaseURL: deps.getBaseURL,
		getTunnelURL: () => SIMULATOR_TUNNEL_URL,
		settings: () => SIMULATOR_DARAJA_SETTINGS,
	});
