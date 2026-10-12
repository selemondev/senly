import { createDarajaClient } from "../client";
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

/** Callbacks are delivered in-process, so the dev tunnel requirement doesn't apply to this origin. */
const SIMULATOR_TUNNEL_URL = "http://test-clock.senly.internal";

/** A Daraja client for customers on a test clock: same payloads and validation, no Safaricom. */
export const createSimulatedDarajaClient = (
	deps: SimulatorDeps & { getBaseURL?: () => string | undefined },
): DarajaClient =>
	createDarajaClient({
		fetch: createSimulatorFetch(deps),
		getBaseURL: deps.getBaseURL,
		getTunnelURL: () => SIMULATOR_TUNNEL_URL,
		initiator: { name: "senly-test-clock", credential: "simulated" },
	});
