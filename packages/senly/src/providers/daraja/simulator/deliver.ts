import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

import type {
	C2BCallbackBody,
	STKCallbackBody,
	TransactionStatusResultBody,
} from "../types";

export const SIMULATOR_SOURCE_IP = "196.201.214.200";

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

const pendingByClock = new Map<string, Set<Promise<void>>>();

const pendingFor = (testClockId?: string): Promise<void>[] =>
	testClockId === undefined
		? [...pendingByClock.values()].flatMap((pending) => [...pending])
		: [...(pendingByClock.get(stripPrefix(testClockId)) ?? [])];

const DELIVERY_LEASE_MS = 60_000;

const deliveriesKey = (queues: InternalQueues, testClockId: string) =>
	`${queues.payment.qualifiedName}:simulator-deliveries:${stripPrefix(testClockId)}`;

export const pendingDeliveryCount = async (
	queues: InternalQueues,
	testClockId: string,
): Promise<number> => {
	const key = deliveriesKey(queues, testClockId);
	const client = await queues.payment.getBackend().client;
	const nowMs = realClock.now().getTime();
	const expired: string[] = [];
	let live = 0;
	for (const [member, expiresAt] of Object.entries(await client.hgetall(key))) {
		if (Number(expiresAt) > nowMs) live += 1;
		else expired.push(member);
	}
	if (expired.length > 0) await client.hdel(key, ...expired);
	return live;
};

const READY_POLL_INTERVAL_MS = 25;
const READY_POLL_LIMIT_MS = 10_000;

export const scheduleDelivery = async (input: {
	testClockId: string;
	queues: InternalQueues;
	deliver: SimulatorDeliver;
	url: string;
	body: SimulatorCallbackBody | (() => Promise<SimulatorCallbackBody | null>);
	ready?: () => Promise<boolean>;
}): Promise<void> => {
	const key = deliveriesKey(input.queues, input.testClockId);
	const member = randomUUID();
	const client = await input.queues.payment.getBackend().client;
	await client.hset(key, {
		[member]: realClock.now().getTime() + DELIVERY_LEASE_MS,
	});

	const run = async () => {
		await sleep(0);
		if (input.ready) {
			const deadline = performance.now() + READY_POLL_LIMIT_MS;
			while (!(await input.ready()) && performance.now() < deadline) {
				await sleep(READY_POLL_INTERVAL_MS);
			}
		}
		const body =
			typeof input.body === "function" ? await input.body() : input.body;
		if (body) await postToSenly(input.deliver, input.url, body);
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
		void client.hdel(key, member).then(undefined, () => undefined);
	};
	void delivery.then(settle, settle);
};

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

export const deliverToSenly =
	(ctx: PaymentContext): SimulatorDeliver =>
	async (request) => {
		const [{ router }, { runWithAdapter }] = await Promise.all([
			import("@/core/api"),
			import("@/core/context/transaction"),
		]);
		const { handler } = router({ ...ctx }, { testClock: true });
		return runWithAdapter(ctx.adapter, () => handler(request));
	};
