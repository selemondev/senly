import { setTimeout as sleep } from "node:timers/promises";

import { stripPrefix } from "@/core/db/utils";
import type { PaymentContext } from "@/core/types/context";

import type {
	C2BCallbackBody,
	STKCallbackBody,
	TransactionStatusResultBody,
} from "../types";

/** The first Safaricom callback address; only requests built by the simulator may claim it. */
export const SIMULATOR_SOURCE_IP = "196.201.214.200";

// Only in-process code can add to this set, so an external request can never pass as the simulator.
const simulatorRequests = new WeakSet<Request>();

export const markSimulatorRequest = (request: Request): Request => {
	simulatorRequests.add(request);
	return request;
};

export const isSimulatorRequest = (request: Request): boolean =>
	simulatorRequests.has(request);

export type SimulatorDeliver = (request: Request) => Promise<Response>;

export type SimulatorCallbackBody =
	| STKCallbackBody
	| TransactionStatusResultBody
	| C2BCallbackBody;

// Keyed by bare test clock id, so one clock's advance never waits on another clock's callbacks.
const pendingByClock = new Map<string, Set<Promise<void>>>();

const pendingFor = (testClockId?: string): Promise<void>[] =>
	testClockId === undefined
		? [...pendingByClock.values()].flatMap((pending) => [...pending])
		: [...(pendingByClock.get(stripPrefix(testClockId)) ?? [])];

/** Callbacks still in flight for one clock, or for every clock when no id is given. */
export const pendingDeliveryCount = (testClockId?: string): number =>
	pendingFor(testClockId).length;

const READY_POLL_INTERVAL_MS = 25;
const READY_POLL_LIMIT_MS = 10_000;

/**
 * Daraja calls back only after the caller has stored the provider reference it matches on, so
 * delivery waits for `ready` (bounded; then delivers anyway, as Safaricom would).
 */
export const scheduleDelivery = (input: {
	testClockId: string;
	deliver: SimulatorDeliver;
	url: string;
	body: SimulatorCallbackBody;
	ready?: () => Promise<boolean>;
}): void => {
	const run = async () => {
		await sleep(0);
		if (input.ready) {
			const deadline = performance.now() + READY_POLL_LIMIT_MS;
			while (!(await input.ready()) && performance.now() < deadline) {
				await sleep(READY_POLL_INTERVAL_MS);
			}
		}
		await postToSenly(input.deliver, input.url, input.body);
	};
	const delivery = run();
	const clockKey = stripPrefix(input.testClockId);
	const pending = pendingByClock.get(clockKey) ?? new Set<Promise<void>>();
	pendingByClock.set(clockKey, pending);
	pending.add(delivery);
	const settle = () => {
		pending.delete(delivery);
		if (pending.size === 0 && pendingByClock.get(clockKey) === pending) {
			pendingByClock.delete(clockKey);
		}
	};
	// Failures surface through `drainDeliveries`; this only keeps them from being unhandled.
	void delivery.then(settle, settle);
};

/** Resolves once no callback is in flight for the clock (or any clock); rejects with the first failure. */
export const drainDeliveries = async (testClockId?: string): Promise<void> => {
	for (
		let pending = pendingFor(testClockId);
		pending.length > 0;
		pending = pendingFor(testClockId)
	) {
		const results = await Promise.allSettled(pending);
		const failed = results.find(
			(result): result is PromiseRejectedResult => result.status === "rejected",
		);
		if (failed) throw failed.reason;
	}
};

/** Posts one callback the way Safaricom would and returns the route's response body. */
export const postToSenly = async (
	deliver: SimulatorDeliver,
	url: string,
	body: SimulatorCallbackBody,
): Promise<string> => {
	const response = await deliver(
		markSimulatorRequest(
			new Request(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
		),
	);
	const text = await response.text();
	if (!response.ok) {
		throw new Error(
			`Simulated Daraja callback to ${url} failed with ${response.status}: ${text}`,
		);
	}
	return text;
};

/** Delivers through the instance's own router, the same path `senly.handler` serves. */
export const deliverToSenly =
	(ctx: PaymentContext): SimulatorDeliver =>
	async (request) => {
		// Imported lazily: the API tree imports the routes, which import this module.
		const [{ router }, { runWithAdapter }] = await Promise.all([
			import("@/core/api"),
			import("@/core/context/transaction"),
		]);
		const { handler } = router({ ...ctx });
		return runWithAdapter(ctx.adapter, () => handler(request));
	};
