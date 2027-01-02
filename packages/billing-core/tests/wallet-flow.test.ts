import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSync } from "oxc-parser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Actor, createActor } from "xstate";

import type { StablecoinAttemptView } from "../src/checkout-client";
import {
	WALLET_DISCOVERY_WINDOW_MS,
	WalletConnectorError,
	type WalletInfo,
} from "../src/wallet";
import {
	WALLET_FLOW_EVENT_TYPES,
	type WalletFlowContext,
	type WalletFlowEvent,
	type WalletFlowState,
	type WalletFlowStep,
	walletAttemptRemainingMs,
	walletFlowMachine,
	walletFlowState,
	walletFlowStep,
} from "../src/wallet-flow";
import {
	listWallets,
	resolveStablecoinFamilies,
	walletConnectInput,
	walletIcon,
} from "../src/wallet-resolve";
import {
	SIMULATED_ACCOUNT,
	SIMULATED_INJECTED_WALLET,
	SIMULATED_NETWORKS,
	SIMULATED_PAIRING_URI,
	SIMULATED_SECOND_WALLET,
	SIMULATED_TRON_NETWORK,
	SIMULATED_WALLETCONNECT_PROJECT_ID,
	SIMULATED_WALLETCONNECT_WALLET,
	type SimulatedStablecoin,
	type SimulatedStablecoinOptions,
	simulatedAbortError,
	simulatedAttemptView,
	simulatedConnector,
	simulatedFamilyClient,
	simulatedStablecoin,
} from "./support/wallet-simulation";

type EventType = (typeof WALLET_FLOW_EVENT_TYPES)[number];

const PAST_EXPIRY = { serverTime: "2026-11-18T12:15:01.000Z" };
const LATER = { serverTime: "2026-11-18T12:01:00.000Z" };
const SECOND_ACCOUNT = "0x2222222222222222222222222222222222222222";
const NETWORKS_WITH_TRON = [...SIMULATED_NETWORKS, SIMULATED_TRON_NETWORK];

type Flow = SimulatedStablecoin & {
	actor: Actor<typeof walletFlowMachine>;
	send(event: WalletFlowEvent): void;
	can(event: WalletFlowEvent): boolean;
	state(): WalletFlowState;
	step(): WalletFlowStep;
	context(): WalletFlowContext;
};

function startFlow(
	options: SimulatedStablecoinOptions = {},
	prepare?: (sim: SimulatedStablecoin) => void,
): Flow {
	const sim = simulatedStablecoin({
		wallets: [SIMULATED_INJECTED_WALLET, SIMULATED_SECOND_WALLET],
		...options,
	});
	prepare?.(sim);
	const actor = createActor(walletFlowMachine, { input: sim.input });
	actor.start();
	return {
		...sim,
		actor,
		send: (event) => actor.send(event),
		can: (event) => actor.getSnapshot().can(event),
		state: () => walletFlowState(actor.getSnapshot()),
		step: () => walletFlowStep(actor.getSnapshot()),
		context: () => actor.getSnapshot().context,
	};
}

async function flush() {
	for (let round = 0; round < 25; round += 1) await Promise.resolve();
}

async function settleDiscovery() {
	await vi.advanceTimersByTimeAsync(WALLET_DISCOVERY_WINDOW_MS);
	await flush();
}

async function choose(flow: Flow, network = "base", asset = "USDC") {
	flow.send({ type: "CHOOSE_ASSET", network, asset });
	await flush();
}

async function toWalletList(flow: Flow, network = "base") {
	await choose(flow, network);
	flow.send({ type: "PAY_WITH_WALLET" });
	await settleDiscovery();
}

async function toReady(flow: Flow, walletId = SIMULATED_INJECTED_WALLET.id) {
	await toWalletList(flow);
	flow.send({ type: "CHOOSE_WALLET", walletId });
	await flush();
}

async function toSent(flow: Flow) {
	await toReady(flow);
	flow.send({ type: "CONFIRM_PAY" });
	await flush();
}

async function toInstructions(flow: Flow, network = "base", asset = "USDC") {
	await choose(flow, network, asset);
	if (flow.state() === "choosing_method") flow.send({ type: "PAY_BY_SENDING" });
	await flush();
}

function currentAttempt(flow: Flow): StablecoinAttemptView {
	const { attempt } = flow.context();
	if (attempt === null) throw new Error("the flow holds no attempt");
	return attempt;
}

function viewEvent(
	flow: Flow,
	patch: Partial<StablecoinAttemptView>,
): WalletFlowEvent {
	return { type: "ATTEMPT_VIEW", view: { ...currentAttempt(flow), ...patch } };
}

function tableEvent(type: EventType, flow: Flow): WalletFlowEvent {
	switch (type) {
		case "CHOOSE_ASSET":
			return { type, network: "base", asset: "USDC" };
		case "CHOOSE_WALLET":
			return {
				type,
				walletId: flow.context().wallets[0]?.id ?? SIMULATED_INJECTED_WALLET.id,
			};
		case "REPORT_TRANSACTION":
			return { type, txId: "0xmadeup" };
		case "ATTEMPT_VIEW":
			return {
				type,
				view: flow.context().attempt ?? simulatedAttemptView(),
			};
		default:
			return { type };
	}
}

type Scenario = {
	name: string;
	state: WalletFlowState;
	step: WalletFlowStep;
	setup: () => Promise<Flow>;
	legal: Partial<Record<EventType, WalletFlowState>>;
};

const scenarios: Scenario[] = [
	{
		name: "loading_options",
		state: "loading_options",
		step: "loading_options",
		setup: async () =>
			startFlow({ networks: [] }, (sim) =>
				sim.transport.gates.paymentOptions.hold(),
			),
		legal: { RESUME: "resuming" },
	},
	{
		name: "loading_options, options unavailable",
		state: "loading_options",
		step: "options_unavailable",
		setup: async () => {
			const flow = startFlow({ networks: [] }, (sim) =>
				sim.transport.gates.paymentOptions.failNext(new TypeError("offline")),
			);
			await flush();
			return flow;
		},
		legal: { CHECK_AGAIN: "loading_options", RESUME: "resuming" },
	},
	{
		name: "choosing_asset",
		state: "choosing_asset",
		step: "choosing_asset",
		setup: async () => startFlow(),
		legal: { CHOOSE_ASSET: "reserving", RESUME: "resuming" },
	},
	{
		name: "reserving",
		state: "reserving",
		step: "reserving",
		setup: async () => {
			const flow = startFlow({}, (sim) => sim.transport.gates.pay.hold());
			await choose(flow);
			return flow;
		},
		legal: {},
	},
	{
		name: "choosing_method",
		state: "choosing_method",
		step: "choosing_method",
		setup: async () => {
			const flow = startFlow();
			await choose(flow);
			return flow;
		},
		legal: {
			PAY_WITH_WALLET: "discovering",
			PAY_BY_SENDING: "showing_instructions",
			BACK: "choosing_asset",
			CHANGE_ASSET: "choosing_asset",
			ATTEMPT_VIEW: "choosing_method",
		},
	},
	{
		name: "discovering",
		state: "discovering",
		step: "discovering",
		setup: async () => {
			const flow = startFlow();
			await choose(flow);
			flow.send({ type: "PAY_WITH_WALLET" });
			return flow;
		},
		legal: {
			PAY_BY_SENDING: "showing_instructions",
			BACK: "choosing_method",
			CHANGE_ASSET: "choosing_asset",
			ATTEMPT_VIEW: "discovering",
		},
	},
	{
		name: "choosing_wallet",
		state: "choosing_wallet",
		step: "choosing_wallet",
		setup: async () => {
			const flow = startFlow();
			await toWalletList(flow);
			return flow;
		},
		legal: {
			CHOOSE_WALLET: "connecting",
			PAY_BY_SENDING: "showing_instructions",
			SHOW_QR: "showing_instructions",
			BACK: "choosing_method",
			CHECK_AGAIN: "discovering",
			CHANGE_ASSET: "choosing_asset",
			ATTEMPT_VIEW: "choosing_wallet",
		},
	},
	{
		name: "choosing_wallet, phone list",
		state: "choosing_wallet",
		step: "phone_list",
		setup: async () => {
			const flow = startFlow({ handheld: true, wallets: [] });
			await choose(flow);
			await settleDiscovery();
			return flow;
		},
		legal: {
			CHOOSE_WALLET: "connecting",
			PAY_BY_SENDING: "showing_instructions",
			SHOW_QR: "showing_instructions",
			BACK: "choosing_asset",
			CHECK_AGAIN: "discovering",
			CHANGE_ASSET: "choosing_asset",
			ATTEMPT_VIEW: "choosing_wallet",
		},
	},
	{
		name: "choosing_wallet, no wallet",
		state: "choosing_wallet",
		step: "no_wallet",
		setup: async () => {
			const flow = startFlow({ wallets: [] });
			await toWalletList(flow, "polygon");
			return flow;
		},
		legal: {
			PAY_BY_SENDING: "showing_instructions",
			SHOW_QR: "showing_instructions",
			BACK: "choosing_method",
			CHECK_AGAIN: "discovering",
			CHANGE_ASSET: "choosing_asset",
			ATTEMPT_VIEW: "choosing_wallet",
		},
	},
	{
		name: "connecting",
		state: "connecting",
		step: "connecting",
		setup: async () => {
			const flow = startFlow({}, (sim) => sim.connector.gates.connect.hold());
			await toReady(flow);
			return flow;
		},
		legal: {
			BACK: "choosing_wallet",
			CHANGE_ASSET: "choosing_asset",
			ATTEMPT_VIEW: "connecting",
		},
	},
	{
		name: "switching_network",
		state: "switching_network",
		step: "switching_network",
		setup: async () => {
			const flow = startFlow({}, (sim) =>
				sim.connector.gates.ensureNetwork.hold(),
			);
			await toReady(flow);
			return flow;
		},
		legal: {
			CHANGE_ASSET: "choosing_asset",
			ATTEMPT_VIEW: "switching_network",
		},
	},
	{
		name: "switching_network, switch unavailable",
		state: "switching_network",
		step: "switching_network",
		setup: async () => {
			const flow = startFlow({}, (sim) =>
				sim.connector.gates.ensureNetwork.failNext(
					new WalletConnectorError("network_switch_unavailable"),
				),
			);
			await toReady(flow);
			return flow;
		},
		legal: {
			CHECK_AGAIN: "switching_network",
			CHANGE_ASSET: "choosing_asset",
			ATTEMPT_VIEW: "switching_network",
		},
	},
	{
		name: "ready",
		state: "ready",
		step: "ready",
		setup: async () => {
			const flow = startFlow();
			await toReady(flow);
			return flow;
		},
		legal: {
			CONFIRM_PAY: "awaiting_signature",
			CHANGE_ASSET: "choosing_asset",
			ATTEMPT_VIEW: "ready",
		},
	},
	{
		name: "awaiting_signature",
		state: "awaiting_signature",
		step: "awaiting_signature",
		setup: async () => {
			const flow = startFlow({}, (sim) => sim.connector.gates.send.hold());
			await toSent(flow);
			return flow;
		},
		legal: { ATTEMPT_VIEW: "awaiting_signature" },
	},
	{
		name: "submitted",
		state: "submitted",
		step: "submitted",
		setup: async () => {
			const flow = startFlow({}, (sim) =>
				sim.transport.gates.reportTransaction.hold(),
			);
			await toSent(flow);
			return flow;
		},
		legal: { ATTEMPT_VIEW: "submitted" },
	},
	{
		name: "submitted, outcome unknown",
		state: "submitted",
		step: "submitted",
		setup: async () => {
			const flow = startFlow({}, (sim) =>
				sim.connector.gates.send.failNext(
					new WalletConnectorError("outcome_unknown"),
				),
			);
			await toSent(flow);
			return flow;
		},
		legal: { ATTEMPT_VIEW: "submitted" },
	},
	{
		name: "showing_instructions",
		state: "showing_instructions",
		step: "showing_instructions",
		setup: async () => {
			const flow = startFlow();
			await toInstructions(flow);
			return flow;
		},
		legal: {
			REPORT_TRANSACTION: "showing_instructions",
			ATTEMPT_VIEW: "showing_instructions",
			BACK: "choosing_method",
			CHANGE_ASSET: "choosing_asset",
		},
	},
	{
		name: "showing_instructions, phone with the QR collapsed",
		state: "showing_instructions",
		step: "showing_instructions",
		setup: async () => {
			const flow = startFlow({ handheld: true, wallets: [] });
			await toInstructions(flow);
			return flow;
		},
		legal: {
			SHOW_QR: "showing_instructions",
			REPORT_TRANSACTION: "showing_instructions",
			ATTEMPT_VIEW: "showing_instructions",
			BACK: "choosing_method",
			CHANGE_ASSET: "choosing_asset",
		},
	},
	{
		name: "showing_instructions, manual only",
		state: "showing_instructions",
		step: "showing_instructions",
		setup: async () => {
			const flow = startFlow({ networks: NETWORKS_WITH_TRON });
			await toInstructions(flow, "tron", "USDT");
			return flow;
		},
		legal: {
			REPORT_TRANSACTION: "showing_instructions",
			ATTEMPT_VIEW: "showing_instructions",
			BACK: "choosing_asset",
			CHANGE_ASSET: "choosing_asset",
		},
	},
	{
		name: "detected",
		state: "detected",
		step: "detected",
		setup: async () => {
			const flow = startFlow();
			await toInstructions(flow);
			flow.send(viewEvent(flow, { stage: "detected", ...LATER }));
			return flow;
		},
		legal: { ATTEMPT_VIEW: "detected" },
	},
	{
		name: "confirming",
		state: "confirming",
		step: "confirming",
		setup: async () => {
			const flow = startFlow();
			await toInstructions(flow);
			flow.send(viewEvent(flow, { stage: "confirming", ...LATER }));
			return flow;
		},
		legal: { ATTEMPT_VIEW: "confirming" },
	},
	{
		name: "succeeded",
		state: "succeeded",
		step: "succeeded",
		setup: async () => {
			const flow = startFlow();
			await toInstructions(flow);
			flow.send(viewEvent(flow, { stage: "succeeded", ...LATER }));
			return flow;
		},
		legal: {},
	},
	{
		name: "failed",
		state: "failed",
		step: "failed",
		setup: async () => {
			const flow = startFlow();
			await toInstructions(flow);
			flow.send(viewEvent(flow, { stage: "failed", ...LATER }));
			return flow;
		},
		legal: { CHANGE_ASSET: "choosing_asset" },
	},
	{
		name: "under_review",
		state: "under_review",
		step: "under_review",
		setup: async () => {
			const flow = startFlow();
			await toInstructions(flow);
			flow.send(viewEvent(flow, { stage: "under_review", ...LATER }));
			return flow;
		},
		legal: { ATTEMPT_VIEW: "under_review" },
	},
	{
		name: "expired",
		state: "expired",
		step: "expired",
		setup: async () => {
			const flow = startFlow();
			await toInstructions(flow);
			flow.send(viewEvent(flow, PAST_EXPIRY));
			return flow;
		},
		legal: { ATTEMPT_VIEW: "expired", CHANGE_ASSET: "choosing_asset" },
	},
	{
		name: "resuming",
		state: "resuming",
		step: "resuming",
		setup: async () => {
			const flow = startFlow({}, (sim) => sim.transport.gates.attempt.hold());
			flow.send({ type: "RESUME" });
			return flow;
		},
		legal: {},
	},
];

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("wallet flow transitions", () => {
	for (const scenario of scenarios) {
		it(`reaches ${scenario.name}`, async () => {
			const flow = await scenario.setup();
			expect(flow.state()).toBe(scenario.state);
			expect(flow.step()).toBe(scenario.step);
			flow.actor.stop();
		});

		for (const type of WALLET_FLOW_EVENT_TYPES) {
			const expected = scenario.legal[type];
			it(`${scenario.name} × ${type} → ${expected ?? "rejected"}`, async () => {
				const flow = await scenario.setup();
				const event = tableEvent(type, flow);
				const before = flow.actor.getSnapshot();
				expect(flow.can(event)).toBe(expected !== undefined);
				flow.send(event);
				expect(flow.state()).toBe(expected ?? scenario.state);
				if (expected === undefined)
					expect(flow.actor.getSnapshot().value).toEqual(before.value);
				flow.actor.stop();
			});
		}
	}
});

describe("wallet flow", () => {
	it.each([true, false])(
		"finishes without a transfer when no payment is required (wallet enabled: %s)",
		async (withClient) => {
			const flow = startFlow({ withClient }, (sim) =>
				sim.transport.gates.pay.hold(),
			);
			await choose(flow);
			flow.transport.gates.pay.resolve({ nextAction: { type: "complete" } });
			await flush();
			expect(flow.step()).toBe("succeeded");
			expect(flow.context().attempt).toBeNull();
			expect(flow.context().note).toBeNull();
			expect(
				flow.can({ type: "CHOOSE_ASSET", network: "base", asset: "USDC" }),
			).toBe(false);
			expect(flow.can({ type: "CONFIRM_PAY" })).toBe(false);
			expect(flow.can({ type: "RESUME" })).toBe(false);
			expect(flow.transport.gates.pay.calls).toHaveLength(1);
			expect(flow.transport.gates.attempt.calls).toHaveLength(0);
			expect(flow.transport.gates.reportTransaction.calls).toHaveLength(0);
			expect(flow.connector.discoveries).toBe(0);
			expect(flow.connector.gates.connect.calls).toHaveLength(0);
			expect(flow.connector.gates.send.calls).toHaveLength(0);
		},
	);

	it("keeps a mismatched payment action retryable", async () => {
		const flow = startFlow({}, (sim) => sim.transport.gates.pay.hold());
		await choose(flow);
		flow.transport.gates.pay.resolve({
			nextAction: { type: "approve_on_phone" },
		});
		await flush();
		expect(flow.state()).toBe("choosing_asset");
		expect(flow.context().note).toBe("reserve_failed");
	});

	it("reserves with the wallet channel when the family has a client and the manual channel otherwise", async () => {
		const flow = startFlow({ networks: NETWORKS_WITH_TRON });
		await choose(flow);
		flow.send({ type: "CHANGE_ASSET" });
		await choose(flow, "tron", "USDT");
		expect(
			flow.transport.gates.pay.calls.map((call) => call.args[0].selection),
		).toEqual([
			{ type: "stablecoin", network: "base", asset: "USDC", channel: "wallet" },
			{ type: "stablecoin", network: "tron", asset: "USDT", channel: "manual" },
		]);
		expect(flow.state()).toBe("showing_instructions");

		const noClient = startFlow({ withClient: false });
		await choose(noClient);
		expect(noClient.transport.gates.pay.calls[0]?.args[0].selection).toEqual({
			type: "stablecoin",
			network: "base",
			asset: "USDC",
			channel: "manual",
		});
		expect(noClient.state()).toBe("showing_instructions");
	});

	it("sends one idempotency key per press and reuses it when the same choice is retried", async () => {
		const flow = startFlow({}, (sim) =>
			sim.transport.gates.pay.failNext(new TypeError("Failed to fetch")),
		);
		await choose(flow);
		expect(flow.state()).toBe("choosing_asset");
		expect(flow.context().note).toBe("reserve_failed");
		await choose(flow);
		expect(flow.state()).toBe("choosing_method");
		expect(flow.context().note).toBeNull();
		flow.send({ type: "CHANGE_ASSET" });
		await choose(flow, "ethereum", "USDT");
		flow.send({ type: "CHANGE_ASSET" });
		await choose(flow);
		expect(
			flow.transport.gates.pay.calls.map((call) => call.args[0].idempotencyKey),
		).toEqual(["key_1", "key_1", "key_2", "key_3"]);
		expect(flow.transport.attempts).toHaveLength(3);
	});

	it.each([true, false])(
		"does not offer a second payment on a replay with a transaction ID (wallet %s)",
		async (withClient) => {
			const flow = startFlow({ withClient, attempt: { txId: "0xabc" } });
			await choose(flow);
			expect(flow.state()).toBe("submitted");
			expect(flow.context().txId).toBe("0xabc");
			expect(flow.transport.gates.reportTransaction.calls).toHaveLength(0);
			expect(flow.connector.walletRequests).toBe(0);
		},
	);

	it("checks the current deadline before displaying a replayed reservation", async () => {
		const flow = startFlow({}, ({ transport }) => {
			const pay = transport.pay;
			let lost = true;
			transport.pay = async (input, signal) => {
				const result = await pay(input, signal);
				if (lost) {
					lost = false;
					transport.update({ stage: "expired", ...PAST_EXPIRY });
					throw new TypeError("Lost response");
				}
				return result;
			};
		});
		await choose(flow);
		expect(flow.context().note).toBe("reserve_failed");
		await choose(flow);
		expect(flow.state()).toBe("expired");
		expect(flow.transport.attempts).toHaveLength(1);
	});

	it("reuses a reservation key only while the customer and selection match", async () => {
		const flow = startFlow();
		for (const email of ["a@example.com", "a@example.com", "b@example.com"]) {
			flow.transport.gates.pay.failNext(new TypeError("Failed to fetch"));
			flow.send({
				type: "CHOOSE_ASSET",
				network: "base",
				asset: "USDC",
				customer: { email, firstName: "Ada", lastName: "Lovelace" },
			});
			await flush();
		}
		expect(
			flow.transport.gates.pay.calls.map((call) => call.args[0].idempotencyKey),
		).toEqual(["key_1", "key_1", "key_2"]);
	});

	it("loads the options from the transport when the input carries none", async () => {
		const flow = startFlow({ networks: [] });
		expect(flow.state()).toBe("loading_options");
		await flush();
		expect(flow.state()).toBe("choosing_asset");
		expect(flow.context().networks).toEqual(SIMULATED_NETWORKS);
	});

	it("returns a declined transfer to ready with the transfer note and posts no hint", async () => {
		const flow = startFlow({}, (sim) =>
			sim.connector.gates.send.failNext(
				new WalletConnectorError("user_rejected"),
			),
		);
		await toSent(flow);
		expect(flow.state()).toBe("ready");
		expect(flow.context().note).toBe("transfer_declined");
		expect(flow.transport.gates.reportTransaction.calls).toEqual([]);
		flow.send({ type: "CONFIRM_PAY" });
		expect(flow.context().note).toBeNull();
	});

	it.each([
		["insufficient_fee_funds", "insufficient_fee_funds"],
		["insufficient_funds", "insufficient_funds"],
		["user_rejected", "transfer_declined"],
		["wallet_unavailable", "send_failed"],
	] as const)(
		"returns %s to ready with its note and posts no hint",
		async (code, expected) => {
			const flow = startFlow({}, (sim) =>
				sim.connector.gates.send.failNext(new WalletConnectorError(code)),
			);
			await toSent(flow);
			expect(flow.state()).toBe("ready");
			expect(flow.context().note).toBe(expected);
			expect(flow.transport.gates.reportTransaction.calls).toEqual([]);
			flow.connector.emit({
				type: "account",
				account: SIMULATED_ACCOUNT.toLowerCase(),
			});
			expect(flow.context().note).toBe(expected);
			flow.connector.emit({ type: "account", account: SECOND_ACCOUNT });
			expect(flow.context().note).toBeNull();
		},
	);

	it.each([
		"insufficient_fee_funds",
		"insufficient_funds",
		"user_rejected",
		"wallet_unavailable",
	] as const)(
		"ignores a late %s from the previous account and lets the new account pay",
		async (code) => {
			const flow = startFlow({}, (sim) => sim.connector.gates.send.hold());
			await toSent(flow);
			flow.connector.emit({ type: "account", account: SECOND_ACCOUNT });
			flow.connector.gates.send.reject(new WalletConnectorError(code));
			await flush();
			expect(flow.state()).toBe("ready");
			expect(flow.context().note).toBeNull();
			flow.connector.gates.send.release();
			flow.send({ type: "CONFIRM_PAY" });
			await flush();
			expect(flow.connector.gates.send.calls[1]?.args[0].session.account).toBe(
				SECOND_ACCOUNT,
			);
			expect(flow.state()).toBe("submitted");
		},
	);

	it.each(["sent", "outcome_unknown"] as const)(
		"keeps a pending transfer with outcome %s submitted after switching accounts",
		async (outcome) => {
			const flow = startFlow({}, (sim) => sim.connector.gates.send.hold());
			await toSent(flow);
			flow.connector.emit({ type: "account", account: SECOND_ACCOUNT });
			await vi.advanceTimersByTimeAsync(900_000);
			if (outcome === "sent")
				flow.connector.gates.send.resolve({ txId: "0xabc" });
			else flow.connector.gates.send.reject(new WalletConnectorError(outcome));
			await flush();
			expect(flow.state()).toBe("submitted");
			expect(flow.context().txId).toBe(outcome === "sent" ? "0xabc" : null);
			expect(flow.transport.gates.reportTransaction.calls).toHaveLength(
				outcome === "sent" ? 1 : 0,
			);
			expect(flow.can({ type: "CONFIRM_PAY" })).toBe(false);
		},
	);

	it("treats an unclassified send failure as a possibly sent transfer", async () => {
		const flow = startFlow({}, (sim) =>
			sim.connector.gates.send.failNext(new Error("wallet crashed")),
		);
		await toSent(flow);
		expect(flow.state()).toBe("submitted");
		expect(flow.context().txId).toBeNull();
	});

	it("returns wallet_unavailable to ready with the could-not-send note", async () => {
		const flow = startFlow({}, (sim) =>
			sim.connector.gates.send.failNext(
				new WalletConnectorError("wallet_unavailable"),
			),
		);
		await toSent(flow);
		expect(flow.state()).toBe("ready");
		expect(flow.context().note).toBe("send_failed");
	});

	it("switches the network again when the wallet changed chain without a watch event", async () => {
		const flow = startFlow({}, (sim) =>
			sim.connector.gates.send.failNext(
				new WalletConnectorError("network_not_supported"),
			),
		);
		await toReady(flow);
		const before = flow.connector.gates.ensureNetwork.calls.length;
		flow.connector.gates.ensureNetwork.hold();
		flow.send({ type: "CONFIRM_PAY" });
		await flush();
		expect(flow.state()).toBe("switching_network");
		expect(flow.context().note).toBe("switch_unavailable");
		expect(flow.connector.gates.ensureNetwork.calls.length).toBe(before + 1);
	});

	it("keeps the flow alive when reporting the transaction fails offline", async () => {
		const flow = startFlow({}, (sim) =>
			sim.transport.gates.reportTransaction.failNext(new TypeError("offline")),
		);
		await toSent(flow);
		await flush();
		expect(flow.actor.getSnapshot().status).toBe("active");
		flow.send(viewEvent(flow, { stage: "detected", ...LATER }));
		expect(flow.state()).toBe("detected");
	});

	it("keeps the flow alive when a manual report fails offline", async () => {
		const flow = startFlow({}, (sim) =>
			sim.transport.gates.reportTransaction.failNext(new TypeError("offline")),
		);
		await toInstructions(flow);
		flow.send({ type: "REPORT_TRANSACTION", txId: "0xfeed" });
		await flush();
		expect(flow.actor.getSnapshot().status).toBe("active");
		flow.send(viewEvent(flow, { stage: "detected", ...LATER }));
		expect(flow.state()).toBe("detected");
	});

	it("returns a declined connection to the wallet list with the connection note", async () => {
		const flow = startFlow({}, (sim) =>
			sim.connector.gates.connect.failNext(
				new WalletConnectorError("user_rejected"),
			),
		);
		await toReady(flow);
		expect(flow.state()).toBe("choosing_wallet");
		expect(flow.context().note).toBe("connection_declined");
		expect(flow.connector.gates.disconnect.calls).toEqual([]);
		flow.send({
			type: "CHOOSE_WALLET",
			walletId: SIMULATED_INJECTED_WALLET.id,
		});
		expect(flow.context().note).toBeNull();
	});

	it.each([
		[
			"an outcome_unknown send",
			() => new WalletConnectorError("outcome_unknown"),
		],
		["a send aborted mid-call", () => simulatedAbortError()],
	])(
		"moves %s to submitted with no transaction id and never sends again",
		async (_, error) => {
			const flow = startFlow({}, (sim) =>
				sim.connector.gates.send.failNext(error()),
			);
			await toSent(flow);
			expect(flow.state()).toBe("submitted");
			expect(flow.context().txId).toBeNull();
			expect(flow.can({ type: "CONFIRM_PAY" })).toBe(false);
			for (const type of WALLET_FLOW_EVENT_TYPES)
				flow.send(tableEvent(type, flow));
			await vi.advanceTimersByTimeAsync(60_000);
			expect(flow.state()).toBe("submitted");
			expect(flow.transport.gates.reportTransaction.calls).toEqual([]);
			expect(flow.connector.walletRequests).toBe(1);
			expect(flow.connector.gates.send.calls).toHaveLength(1);
		},
	);

	it("moves an unknown send on when the attempt view changes", async () => {
		const flow = startFlow({}, (sim) =>
			sim.connector.gates.send.failNext(
				new WalletConnectorError("outcome_unknown"),
			),
		);
		await toSent(flow);
		flow.send(viewEvent(flow, LATER));
		expect(flow.state()).toBe("submitted");
		flow.send(viewEvent(flow, { stage: "detected", ...LATER }));
		expect(flow.state()).toBe("detected");
	});

	it("expires an unknown send once server time passes expires_at", async () => {
		const flow = startFlow({}, (sim) =>
			sim.connector.gates.send.failNext(
				new WalletConnectorError("outcome_unknown"),
			),
		);
		await toSent(flow);
		flow.send(viewEvent(flow, PAST_EXPIRY));
		expect(flow.state()).toBe("expired");
	});

	it("posts the transaction hint once from submitted", async () => {
		const flow = startFlow();
		await toSent(flow);
		expect(flow.state()).toBe("submitted");
		const { txId } = flow.context();
		expect(txId).toMatch(/^0x[0-9a-f]{64}$/);
		expect(
			flow.transport.gates.reportTransaction.calls.map((call) => call.args[0]),
		).toEqual([{ attemptId: "att_1", txId }]);
		const sent = flow.connector.gates.send.calls[0]?.args[0];
		expect(sent).toMatchObject({
			network: { id: "base", chainId: "8453", name: "Base" },
			assetId: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
			to: currentAttempt(flow).address,
			amount: "10354213",
		});
	});

	it("keeps detected on screen for at least 1200 ms before confirming", async () => {
		const flow = startFlow();
		await toInstructions(flow);
		flow.send(viewEvent(flow, { stage: "detected", ...LATER }));
		expect(flow.state()).toBe("detected");
		await vi.advanceTimersByTimeAsync(100);
		flow.send(
			viewEvent(flow, {
				stage: "confirming",
				serverTime: "2026-11-18T12:01:01.000Z",
			}),
		);
		expect(flow.state()).toBe("detected");
		await vi.advanceTimersByTimeAsync(1_099);
		expect(flow.state()).toBe("detected");
		await vi.advanceTimersByTimeAsync(1);
		expect(flow.state()).toBe("confirming");
	});

	it("stays on detected past 1200 ms until the view moves on", async () => {
		const flow = startFlow();
		await toInstructions(flow);
		flow.send(viewEvent(flow, { stage: "detected", ...LATER }));
		await vi.advanceTimersByTimeAsync(5_000);
		expect(flow.state()).toBe("detected");
		flow.send(
			viewEvent(flow, {
				stage: "succeeded",
				serverTime: "2026-11-18T12:02:00.000Z",
			}),
		);
		expect(flow.state()).toBe("succeeded");
	});

	describe("expiry", () => {
		it("never enters expired from awaiting_signature", async () => {
			const flow = startFlow({}, (sim) => sim.connector.gates.send.hold());
			await toSent(flow);
			flow.send(viewEvent(flow, PAST_EXPIRY));
			flow.send(viewEvent(flow, { stage: "expired", ...PAST_EXPIRY }));
			expect(flow.state()).toBe("awaiting_signature");
		});

		it("never enters expired from confirming", async () => {
			const flow = startFlow();
			await toInstructions(flow);
			flow.send(viewEvent(flow, { stage: "confirming", ...LATER }));
			flow.send(viewEvent(flow, { stage: "confirming", ...PAST_EXPIRY }));
			flow.send(viewEvent(flow, { stage: "expired", ...PAST_EXPIRY }));
			expect(flow.state()).toBe("confirming");
		});

		it("never enters expired from submitted with a transaction id", async () => {
			const flow = startFlow();
			await toSent(flow);
			flow.send(viewEvent(flow, PAST_EXPIRY));
			flow.send(viewEvent(flow, { stage: "expired", ...PAST_EXPIRY }));
			expect(flow.state()).toBe("submitted");
		});

		it("blocks a payment at expiry between polls even if a view is repeated", async () => {
			vi.setSystemTime(new Date("2020-01-01T00:00:00Z"));
			const flow = startFlow();
			await toReady(flow);
			const view = viewEvent(flow, { serverTime: "2026-11-18T12:14:59.000Z" });
			flow.send(view);
			await vi.advanceTimersByTimeAsync(999);
			flow.send(view);
			await vi.advanceTimersByTimeAsync(1);
			flow.send({ type: "CONFIRM_PAY" });
			await flush();
			expect(flow.connector.gates.send.calls).toHaveLength(0);
			expect(flow.state()).toBe("expired");
			expect(walletAttemptRemainingMs(flow.context())).toBe(0);
		});

		it("keeps a late poll from reopening an expired payment window", async () => {
			const flow = startFlow();
			await toReady(flow);
			flow.send(viewEvent(flow, { serverTime: "2026-11-18T12:14:59.000Z" }));
			await vi.advanceTimersByTimeAsync(1_100);
			expect(walletAttemptRemainingMs(flow.context())).toBe(0);
			flow.send(viewEvent(flow, { serverTime: "2026-11-18T12:14:59.100Z" }));
			flow.send({ type: "CONFIRM_PAY" });
			await flush();
			expect(flow.connector.gates.send.calls).toHaveLength(0);
			expect(flow.state()).toBe("expired");
			expect(walletAttemptRemainingMs(flow.context())).toBe(0);
		});

		it.each(["extension", "resumption"])(
			"accepts a fresh deadline after a server %s",
			async (change) => {
				const flow = startFlow();
				await toReady(flow);
				flow.send(viewEvent(flow, { serverTime: "2026-11-18T12:14:59.000Z" }));
				if (change === "resumption")
					flow.send(viewEvent(flow, { networkDelayed: true }));
				await vi.advanceTimersByTimeAsync(1_100);
				flow.send(
					viewEvent(flow, {
						serverTime: "2026-11-18T12:14:59.100Z",
						expiresAt:
							change === "extension"
								? "2026-11-18T12:15:01.000Z"
								: "2026-11-18T12:15:00.000Z",
						networkDelayed: false,
					}),
				);
				expect(walletAttemptRemainingMs(flow.context(), Date.now() + 100)).toBe(
					change === "extension" ? 1_800 : 800,
				);
				flow.send({ type: "CONFIRM_PAY" });
				await flush();
				expect(flow.state()).toBe("submitted");
			},
		);

		it("lets a buyer pay in the last millisecond of the reserved window", async () => {
			vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
			const flow = startFlow();
			await toReady(flow);
			await vi.advanceTimersByTimeAsync(
				900_000 - WALLET_DISCOVERY_WINDOW_MS - 1,
			);
			expect(walletAttemptRemainingMs(flow.context())).toBe(1);
			flow.send({ type: "CONFIRM_PAY" });
			await flush();
			expect(flow.state()).toBe("submitted");
		});

		it("leaves the time unknown without a usable server clock", async () => {
			const flow = startFlow({ attempt: { serverTime: "invalid" } });
			expect(walletAttemptRemainingMs(flow.context())).toBeNull();
			await toReady(flow);
			expect(walletAttemptRemainingMs(flow.context())).toBeNull();
		});

		it("pauses local expiry when the server reports a network delay", async () => {
			const flow = startFlow();
			await toReady(flow);
			flow.send(viewEvent(flow, { ...PAST_EXPIRY, networkDelayed: true }));
			await vi.advanceTimersByTimeAsync(900_000);
			expect(walletAttemptRemainingMs(flow.context())).toBeNull();
			flow.send({ type: "CONFIRM_PAY" });
			await flush();
			expect(flow.state()).toBe("submitted");
		});

		it("never enters expired while the network is delayed", async () => {
			const flow = startFlow();
			await toInstructions(flow);
			flow.send(viewEvent(flow, { ...PAST_EXPIRY, networkDelayed: true }));
			expect(flow.state()).toBe("showing_instructions");
		});

		it("enters expired from the states before the transfer once server time passes expires_at", async () => {
			const ready = startFlow();
			await toReady(ready);
			ready.send(viewEvent(ready, PAST_EXPIRY));
			expect(ready.state()).toBe("expired");

			const method = startFlow();
			await choose(method);
			method.send(viewEvent(method, PAST_EXPIRY));
			expect(method.state()).toBe("expired");

			const manual = startFlow();
			await toInstructions(manual);
			manual.send(viewEvent(manual, { stage: "expired", ...LATER }));
			expect(manual.state()).toBe("expired");
		});

		it("follows a late transfer out of expired", async () => {
			const flow = startFlow();
			await toInstructions(flow);
			flow.send(viewEvent(flow, PAST_EXPIRY));
			flow.send(
				viewEvent(flow, {
					stage: "detected",
					serverTime: "2026-11-18T12:16:00.000Z",
				}),
			);
			expect(flow.state()).toBe("detected");
		});

		it("returns to a send that the server saw expire after the wallet declined it", async () => {
			const flow = startFlow({}, (sim) => sim.connector.gates.send.hold());
			await toSent(flow);
			flow.send(viewEvent(flow, PAST_EXPIRY));
			flow.connector.gates.send.reject(
				new WalletConnectorError("user_rejected"),
			);
			await flush();
			expect(flow.state()).toBe("expired");
		});
	});

	describe("discovery", () => {
		it("moves a phone with no injected wallet from choosing_method to the phone list with no buyer event", async () => {
			const flow = startFlow({ handheld: true, wallets: [] });
			await choose(flow);
			expect(flow.state()).toBe("choosing_method");
			expect(flow.step()).toBe("discovering");
			await settleDiscovery();
			expect(flow.state()).toBe("choosing_wallet");
			expect(flow.step()).toBe("phone_list");
			expect(flow.context().wallets).toEqual([SIMULATED_WALLETCONNECT_WALLET]);
		});

		it("keeps the Pay step on a phone whose browser has an injected wallet", async () => {
			const flow = startFlow({
				handheld: true,
				wallets: [SIMULATED_INJECTED_WALLET],
			});
			await choose(flow);
			expect(flow.step()).toBe("choosing_method");
			await settleDiscovery();
			expect(flow.state()).toBe("choosing_method");
		});

		it("waits at most 400 ms in discovering", async () => {
			const flow = startFlow({ announceDelayMs: 1_000 });
			await choose(flow);
			flow.send({ type: "PAY_WITH_WALLET" });
			await vi.advanceTimersByTimeAsync(399);
			expect(flow.state()).toBe("discovering");
			await vi.advanceTimersByTimeAsync(1);
			expect(flow.state()).toBe("choosing_wallet");
			await vi.advanceTimersByTimeAsync(1_000);
			expect(flow.context().wallets.map((wallet) => wallet.id)).toEqual([
				SIMULATED_INJECTED_WALLET.id,
				SIMULATED_SECOND_WALLET.id,
				SIMULATED_WALLETCONNECT_WALLET.id,
			]);
		});

		it("shows the wallet list even when one injected wallet is found", async () => {
			const flow = startFlow({ wallets: [SIMULATED_INJECTED_WALLET] });
			await choose(flow);
			flow.send({ type: "PAY_WITH_WALLET" });
			await settleDiscovery();
			expect(flow.state()).toBe("choosing_wallet");
			flow.send({
				type: "CHOOSE_WALLET",
				walletId: SIMULATED_INJECTED_WALLET.id,
			});
			expect(flow.state()).toBe("connecting");
			flow.send({ type: "BACK" });
			expect(flow.state()).toBe("choosing_wallet");
		});

		it("opens discovery on entry to choosing_method and closes it on leaving the wallet steps", async () => {
			const flow = startFlow();
			expect(flow.connector.discoveries).toBe(0);
			await choose(flow);
			expect(flow.connector.openDiscoveries).toBe(1);
			flow.send({ type: "PAY_BY_SENDING" });
			expect(flow.connector.openDiscoveries).toBe(0);
		});

		it("shows no wallet without WalletConnect and checks again on request", async () => {
			const flow = startFlow({ wallets: [] });
			await toWalletList(flow, "polygon");
			expect(flow.step()).toBe("no_wallet");
			expect(flow.connector.discoveries).toBe(1);
			flow.send({ type: "CHECK_AGAIN" });
			expect(flow.state()).toBe("discovering");
			expect(flow.connector.discoveries).toBe(2);
			expect(flow.connector.openDiscoveries).toBe(1);
			flow.connector.announce([SIMULATED_INJECTED_WALLET]);
			await settleDiscovery();
			expect(flow.step()).toBe("choosing_wallet");
		});

		it("lists WalletConnect only when the network carries a project id", async () => {
			const withProject = startFlow();
			await toWalletList(withProject, "base");
			expect(withProject.context().wallets.at(-1)).toEqual(
				SIMULATED_WALLETCONNECT_WALLET,
			);

			const withoutProject = startFlow();
			await toWalletList(withoutProject, "polygon");
			expect(
				withoutProject.context().wallets.map((wallet) => wallet.via),
			).toEqual(["injected", "injected"]);
		});

		it("uses a wallet icon only when it starts with data:image/", async () => {
			const remote: WalletInfo = {
				id: "com.example",
				name: "Example",
				icon: "https://example.com/icon.png",
				via: "injected",
			};
			const script: WalletInfo = {
				id: "com.script",
				name: "Script",
				icon: "javascript:alert(1)",
				via: "injected",
			};
			const flow = startFlow({
				wallets: [remote, SIMULATED_INJECTED_WALLET, script],
				withWalletConnect: false,
			});
			await toWalletList(flow);
			expect(
				flow.context().wallets.map((wallet) => [wallet.id, wallet.icon]),
			).toEqual([
				[remote.id, null],
				[SIMULATED_INJECTED_WALLET.id, SIMULATED_INJECTED_WALLET.icon],
				[script.id, null],
			]);
		});
	});

	describe("connection", () => {
		it("passes the network and its WalletConnect project id to connect", async () => {
			const flow = startFlow();
			await toReady(flow);
			expect(flow.connector.gates.connect.calls[0]?.args[0]).toMatchObject({
				walletId: SIMULATED_INJECTED_WALLET.id,
				network: { id: "base", chainId: "8453", name: "Base" },
				walletConnectProjectId: SIMULATED_WALLETCONNECT_PROJECT_ID,
			});
		});

		it("holds the pairing while connecting and clears it on exit", async () => {
			const flow = startFlow({}, (sim) => sim.walletConnect.gate.hold());
			await toReady(flow, SIMULATED_WALLETCONNECT_WALLET.id);
			expect(flow.state()).toBe("connecting");
			expect(flow.context().pairing?.uri).toBe(SIMULATED_PAIRING_URI);
			expect(flow.walletConnect.gate.calls[0]?.args[0].network.chainId).toBe(
				"8453",
			);
			flow.walletConnect.gate.resolve();
			await flush();
			expect(flow.state()).toBe("ready");
			expect(flow.context().pairing).toBeNull();
			expect(flow.context().session?.walletId).toBe(
				SIMULATED_WALLETCONNECT_WALLET.id,
			);
		});

		it("switches the wallet to the attempt's network before review", async () => {
			const flow = startFlow({}, (sim) =>
				sim.connector.gates.ensureNetwork.hold(),
			);
			await toReady(flow);
			expect(flow.state()).toBe("switching_network");
			flow.connector.gates.ensureNetwork.resolve();
			await flush();
			expect(flow.state()).toBe("ready");
			expect(flow.context().session?.chainId).toBe("8453");
		});

		it("asks for the switch again after the wallet could not switch", async () => {
			const flow = startFlow({}, (sim) =>
				sim.connector.gates.ensureNetwork.failNext(
					new WalletConnectorError("network_switch_unavailable"),
				),
			);
			await toReady(flow);
			expect(flow.context().note).toBe("switch_unavailable");
			flow.send({ type: "CHECK_AGAIN" });
			expect(flow.context().note).toBeNull();
			await flush();
			expect(flow.state()).toBe("ready");
		});

		it("returns to switching_network when the wallet leaves the network in ready", async () => {
			const flow = startFlow();
			await toReady(flow);
			flow.connector.gates.ensureNetwork.hold();
			flow.connector.switchChain("1");
			expect(flow.state()).toBe("switching_network");
		});

		it("follows the account the wallet reports", async () => {
			const flow = startFlow();
			await toReady(flow);
			flow.connector.emit({ type: "account", account: "0xabc" });
			expect(flow.context().session?.account).toBe("0xabc");
		});

		it("returns a session ended in ready to the wallet list with the declined-connection note", async () => {
			const flow = startFlow();
			await toReady(flow);
			expect(flow.connector.openWatches).toBe(1);
			flow.connector.emit({ type: "ended" });
			expect(flow.state()).toBe("choosing_wallet");
			expect(flow.context().note).toBe("connection_declined");
			expect(flow.context().session).toBeNull();
			expect(flow.connector.openWatches).toBe(0);
			expect(flow.connector.gates.disconnect.calls).toEqual([]);
		});

		it("returns a session ended in switching_network to the wallet list", async () => {
			const flow = startFlow({}, (sim) =>
				sim.connector.gates.ensureNetwork.hold(),
			);
			await toReady(flow);
			flow.connector.emit({ type: "ended" });
			expect(flow.state()).toBe("choosing_wallet");
			expect(flow.context().note).toBe("connection_declined");
		});

		it("changes no state when the session ends in awaiting_signature", async () => {
			const flow = startFlow({}, (sim) => sim.connector.gates.send.hold());
			await toSent(flow);
			flow.connector.emit({ type: "ended" });
			expect(flow.state()).toBe("awaiting_signature");
		});

		it("exposes the wallet's app link while it awaits approval", async () => {
			const flow = startFlow(
				{ appLink: "https://metamask.app.link/wc" },
				(sim) => sim.connector.gates.send.hold(),
			);
			await toSent(flow);
			expect(flow.context().appLink).toBe("https://metamask.app.link/wc");
		});
	});

	describe("aborts", () => {
		it("aborts the options call when the flow leaves loading_options", () => {
			const flow = startFlow({ networks: [] }, (sim) =>
				sim.transport.gates.paymentOptions.hold(),
			);
			const signal = flow.transport.gates.paymentOptions.lastSignal;
			expect(signal?.aborted).toBe(false);
			flow.send({ type: "RESUME" });
			expect(signal?.aborted).toBe(true);
		});

		it("aborts connect when the flow leaves connecting", async () => {
			const flow = startFlow({}, (sim) => sim.connector.gates.connect.hold());
			await toReady(flow);
			const signal = flow.connector.gates.connect.lastSignal;
			flow.send({ type: "BACK" });
			expect(signal?.aborted).toBe(true);
			expect(flow.connector.gates.connect.pending).toBe(0);
		});

		it("aborts a WalletConnect pairing when the flow leaves connecting", async () => {
			const flow = startFlow({}, (sim) => sim.walletConnect.gate.hold());
			await toReady(flow, SIMULATED_WALLETCONNECT_WALLET.id);
			const signal = flow.walletConnect.gate.lastSignal;
			flow.send({ type: "CHANGE_ASSET" });
			expect(signal?.aborted).toBe(true);
			expect(flow.context().pairing).toBeNull();
		});

		it("aborts the network switch when the flow leaves switching_network", async () => {
			const flow = startFlow({}, (sim) =>
				sim.connector.gates.ensureNetwork.hold(),
			);
			await toReady(flow);
			const signal = flow.connector.gates.ensureNetwork.lastSignal;
			flow.send({ type: "CHANGE_ASSET" });
			expect(signal?.aborted).toBe(true);
		});

		it("aborts the send when the attempt view moves the flow out of awaiting_signature", async () => {
			const flow = startFlow({}, (sim) => sim.connector.gates.send.hold());
			await toSent(flow);
			const signal = flow.connector.gates.send.lastSignal;
			flow.send(viewEvent(flow, { stage: "detected", ...LATER }));
			expect(flow.state()).toBe("detected");
			expect(signal?.aborted).toBe(true);
		});

		it("aborts the hint when the attempt view moves the flow out of submitted", async () => {
			const flow = startFlow({}, (sim) =>
				sim.transport.gates.reportTransaction.hold(),
			);
			await toSent(flow);
			const signal = flow.transport.gates.reportTransaction.lastSignal;
			flow.send(viewEvent(flow, { stage: "confirming", ...LATER }));
			expect(signal?.aborted).toBe(true);
		});

		it("aborts a reported transaction id when the flow leaves showing_instructions", async () => {
			const flow = startFlow({}, (sim) =>
				sim.transport.gates.reportTransaction.hold(),
			);
			await toInstructions(flow);
			flow.send({ type: "REPORT_TRANSACTION", txId: "0xfeed" });
			const signal = flow.transport.gates.reportTransaction.lastSignal;
			expect(signal?.aborted).toBe(false);
			flow.send({ type: "BACK" });
			expect(signal?.aborted).toBe(true);
		});

		it("aborts the resume read when the flow stops", () => {
			const flow = startFlow({}, (sim) => sim.transport.gates.attempt.hold());
			flow.send({ type: "RESUME" });
			const signal = flow.transport.gates.attempt.lastSignal;
			flow.actor.stop();
			expect(signal?.aborted).toBe(true);
		});

		it("leaves the options step unchanged on abort", async () => {
			const loading = startFlow({ networks: [] }, (sim) =>
				sim.transport.gates.paymentOptions.failNext(simulatedAbortError()),
			);
			await flush();
			expect(loading.step()).toBe("loading_options");
		});

		it("allows a retry with the same key after the transport aborts a live reservation", async () => {
			const flow = startFlow({}, (sim) => sim.transport.gates.pay.hold());
			await choose(flow);
			await vi.advanceTimersByTimeAsync(150);
			flow.transport.gates.pay.reject(simulatedAbortError());
			await flush();
			expect(flow.step()).toBe("choosing_asset");
			expect(flow.context().note).toBe("reserve_failed");
			flow.transport.gates.pay.release();
			await choose(flow);
			expect(flow.step()).toBe("choosing_method");
			expect(
				flow.transport.gates.pay.calls.map(
					(call) => call.args[0].idempotencyKey,
				),
			).toEqual(["key_1", "key_1"]);
		});

		it("cancels the reservation and its progress timer when the flow stops", async () => {
			const flow = startFlow({}, (sim) => sim.transport.gates.pay.hold());
			const before = vi.getTimerCount();
			await choose(flow);
			flow.actor.stop();
			expect(flow.transport.gates.pay.lastSignal?.aborted).toBe(true);
			expect(vi.getTimerCount()).toBe(before);
		});
	});

	describe("disconnect", () => {
		it.each([
			["succeeded", { stage: "succeeded" as const, ...LATER }],
			["under_review", { stage: "under_review" as const, ...LATER }],
			["failed", { stage: "failed" as const, ...LATER }],
			["expired", PAST_EXPIRY],
		])(
			"disconnects the wallet when the flow reaches %s",
			async (state, patch) => {
				const flow = startFlow();
				await toReady(flow);
				flow.send(viewEvent(flow, patch));
				expect(flow.state()).toBe(state);
				expect(flow.connector.gates.disconnect.calls).toHaveLength(1);
				expect(flow.connector.openWatches).toBe(0);
				expect(flow.context().session).toBeNull();
			},
		);

		it("disconnects on Change token or network", async () => {
			const flow = startFlow();
			await toReady(flow);
			flow.send({ type: "CHANGE_ASSET" });
			expect(flow.state()).toBe("choosing_asset");
			expect(flow.connector.gates.disconnect.calls).toHaveLength(1);
			expect(flow.context()).toMatchObject({
				network: null,
				asset: null,
				attempt: null,
				session: null,
				wallet: null,
			});
		});

		it("keeps the wallet connected through a declined transfer and after a paid transfer until settle", async () => {
			const flow = startFlow({}, (sim) =>
				sim.connector.gates.send.failNext(
					new WalletConnectorError("user_rejected"),
				),
			);
			await toSent(flow);
			flow.send({ type: "CONFIRM_PAY" });
			await flush();
			expect(flow.state()).toBe("submitted");
			flow.send(viewEvent(flow, { stage: "confirming", ...LATER }));
			expect(flow.connector.gates.disconnect.calls).toEqual([]);
			flow.send(
				viewEvent(flow, {
					stage: "succeeded",
					serverTime: "2026-11-18T12:02:00.000Z",
				}),
			);
			expect(flow.connector.gates.disconnect.calls).toHaveLength(1);
		});
	});

	describe("partial payments", () => {
		it("returns a partial payment to ready with the remaining amount", async () => {
			const flow = startFlow();
			await toSent(flow);
			flow.send(
				viewEvent(flow, {
					stage: "partially_paid",
					remaining: "354213",
					...LATER,
				}),
			);
			expect(flow.state()).toBe("ready");
			expect(flow.context().txId).toBeNull();
			flow.send({ type: "CONFIRM_PAY" });
			await flush();
			expect(flow.connector.gates.send.calls.at(-1)?.args[0].amount).toBe(
				"354213",
			);
		});

		it("returns a partial manual payment to the instructions after detected", async () => {
			const flow = startFlow();
			await toInstructions(flow);
			flow.send(viewEvent(flow, { stage: "detected", ...LATER }));
			flow.send(
				viewEvent(flow, {
					stage: "partially_paid",
					remaining: "354213",
					serverTime: "2026-11-18T12:01:01.000Z",
				}),
			);
			expect(flow.state()).toBe("detected");
			await vi.advanceTimersByTimeAsync(1_200);
			expect(flow.state()).toBe("showing_instructions");
			expect(currentAttempt(flow).remaining).toBe("354213");
		});

		it("waits in submitted while the partial view still shows the amount that was sent", async () => {
			const partial = { stage: "partially_paid" as const, remaining: "354213" };
			const flow = startFlow({ attempt: partial });
			await toSent(flow);
			flow.send(viewEvent(flow, { ...partial, ...LATER }));
			expect(flow.state()).toBe("submitted");
		});
	});

	describe("manual path", () => {
		it("posts a reported transaction id and changes nothing else", async () => {
			const flow = startFlow();
			await toInstructions(flow);
			const before = flow.actor.getSnapshot();
			flow.send({ type: "REPORT_TRANSACTION", txId: "  0xmadeup  " });
			await flush();
			expect(
				flow.transport.gates.reportTransaction.calls.map(
					(call) => call.args[0],
				),
			).toEqual([{ attemptId: "att_1", txId: "0xmadeup" }]);
			const after = flow.actor.getSnapshot();
			expect(after.value).toEqual(before.value);
			expect(after.context).toEqual(before.context);
			expect(flow.step()).toBe("showing_instructions");
			expect(flow.can({ type: "REPORT_TRANSACTION", txId: "   " })).toBe(false);
		});

		it("shows the QR at once on a computer and only on request on a phone", async () => {
			const desktop = startFlow();
			await toInstructions(desktop);
			expect(desktop.context().qrShown).toBe(true);

			const phone = startFlow({ handheld: true, wallets: [] });
			await toInstructions(phone);
			expect(phone.context().qrShown).toBe(false);
			phone.send({ type: "SHOW_QR" });
			expect(phone.context().qrShown).toBe(true);
			phone.send({ type: "BACK" });
			expect(phone.context().qrShown).toBe(false);
		});

		it("opens the send step with the QR from the phone list's other-device row", async () => {
			const flow = startFlow({ handheld: true, wallets: [] });
			await choose(flow);
			await settleDiscovery();
			flow.send({ type: "SHOW_QR" });
			expect(flow.state()).toBe("showing_instructions");
			expect(flow.context().qrShown).toBe(true);
		});

		it("ignores views for another attempt and views older than the one held", async () => {
			const flow = startFlow();
			await toInstructions(flow);
			expect(
				flow.can(viewEvent(flow, { id: "att_other", stage: "succeeded" })),
			).toBe(false);
			flow.send(viewEvent(flow, LATER));
			expect(
				flow.can(
					viewEvent(flow, {
						stage: "succeeded",
						serverTime: "2026-11-18T12:00:30.000Z",
					}),
				),
			).toBe(false);
			expect(flow.state()).toBe("showing_instructions");
		});
	});

	describe("resume", () => {
		it("resumes a sent attempt to submitted without posting the hint again", async () => {
			const flow = startFlow();
			flow.transport.setCurrent(simulatedAttemptView({ txId: "0xabc" }));
			flow.send({ type: "RESUME" });
			await flush();
			expect(flow.state()).toBe("submitted");
			expect(flow.context().txId).toBe("0xabc");
			expect(flow.transport.gates.reportTransaction.calls).toEqual([]);
		});

		it("resumes an open attempt at the Pay step with no wallet connected", async () => {
			const flow = startFlow();
			flow.transport.setCurrent(simulatedAttemptView());
			flow.send({ type: "RESUME" });
			await flush();
			expect(flow.state()).toBe("choosing_method");
			expect(walletAttemptRemainingMs(flow.context())).toBe(900_000);
			expect(flow.context()).toMatchObject({
				session: null,
				network: { id: "base" },
				asset: { symbol: "USDC" },
				walletPath: true,
			});
		});

		it("resumes an attempt that has no wallet entry to the instructions", async () => {
			const flow = startFlow({ networks: NETWORKS_WITH_TRON });
			flow.transport.setCurrent(
				simulatedAttemptView({ network: "tron", asset: "USDT" }),
			);
			flow.send({ type: "RESUME" });
			await flush();
			expect(flow.state()).toBe("showing_instructions");
		});

		it("resumes a detected attempt to detected", async () => {
			const flow = startFlow();
			flow.transport.setCurrent(simulatedAttemptView({ stage: "detected" }));
			flow.send({ type: "RESUME" });
			await flush();
			expect(flow.state()).toBe("detected");
		});

		it("resumes to the token choice when there is no attempt", async () => {
			const flow = startFlow({ networks: [] });
			flow.send({ type: "RESUME" });
			await flush();
			expect(flow.state()).toBe("choosing_asset");
			expect(flow.context().networks).toEqual(SIMULATED_NETWORKS);
		});
	});
});

describe("resolveStablecoinFamilies", () => {
	const evm = simulatedFamilyClient(simulatedConnector({ family: "evm" }));
	const bitcoin = simulatedFamilyClient(
		simulatedConnector({ family: "bitcoin" }),
	);
	const solana = simulatedFamilyClient(
		simulatedConnector({ family: "solana" }),
	);

	it("gives a network with its family's client the wallet and manual paths", () => {
		const [base] = resolveStablecoinFamilies(SIMULATED_NETWORKS, [evm]);
		expect(base).toMatchObject({ client: evm, paths: ["wallet", "manual"] });
	});

	it("gives a network with no client the manual path only", () => {
		expect(
			resolveStablecoinFamilies(SIMULATED_NETWORKS, []).map(
				(resolved) => resolved.paths,
			),
		).toEqual([["manual"], ["manual"], ["manual"]]);
	});

	it("gives a family billing-core does not know the manual path only, even with a client", () => {
		const [resolved] = resolveStablecoinFamilies(
			[{ ...SIMULATED_TRON_NETWORK, id: "bitcoin", family: "bitcoin" }],
			[bitcoin],
		);
		expect(resolved).toMatchObject({ client: null, paths: ["manual"] });
	});

	it("ignores a client for a family the server did not return", () => {
		const resolved = resolveStablecoinFamilies(SIMULATED_NETWORKS, [
			solana,
			evm,
		]);
		expect(resolved.map((entry) => entry.client)).toEqual([evm, evm, evm]);
		expect(resolved.map((entry) => entry.network)).toEqual(SIMULATED_NETWORKS);
	});

	it("passes the network's WalletConnect project id to connect and configures nothing", () => {
		const [base, , polygon] = SIMULATED_NETWORKS;
		if (!base || !polygon) throw new Error("fixtures changed");
		expect(walletConnectInput(base, "walletconnect")).toEqual({
			walletId: "walletconnect",
			network: { id: "base", chainId: "8453", name: "Base" },
			walletConnectProjectId: SIMULATED_WALLETCONNECT_PROJECT_ID,
			onPairing: undefined,
		});
		expect(
			walletConnectInput(polygon, "io.metamask").walletConnectProjectId,
		).toBeNull();
	});

	it("uses an icon only when it starts with data:image/", () => {
		expect(walletIcon("data:image/svg+xml;base64,PHN2Zy8+")).toBe(
			"data:image/svg+xml;base64,PHN2Zy8+",
		);
		expect(walletIcon("https://example.com/icon.png")).toBeNull();
		expect(walletIcon("data:text/html;base64,PGgxPg==")).toBeNull();
		expect(walletIcon(" data:image/png;base64,AA")).toBeNull();
		expect(walletIcon(null)).toBeNull();
	});

	it("orders injected wallets by name, then on-phone wallets, then WalletConnect", () => {
		const [base] = SIMULATED_NETWORKS;
		if (!base) throw new Error("fixtures changed");
		const onPhone: WalletInfo = {
			id: "app.phantom",
			name: "Phantom",
			icon: null,
			via: "mobile_wallet_adapter",
		};
		const listed = listWallets(
			[
				SIMULATED_WALLETCONNECT_WALLET,
				onPhone,
				SIMULATED_SECOND_WALLET,
				SIMULATED_INJECTED_WALLET,
				SIMULATED_INJECTED_WALLET,
			],
			base,
		);
		expect(listed.map((wallet) => wallet.id)).toEqual([
			SIMULATED_INJECTED_WALLET.id,
			SIMULATED_SECOND_WALLET.id,
			onPhone.id,
			SIMULATED_WALLETCONNECT_WALLET.id,
		]);
	});
});

describe("wallet sources", () => {
	const packagesDir = fileURLToPath(new URL("../..", import.meta.url));

	function sourceFiles(directory: string): string[] {
		const files: string[] = [];
		for (const entry of readdirSync(directory)) {
			const path = join(directory, entry);
			if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
			else if (/\.(ts|tsx|js|jsx|vue|svelte)$/.test(entry)) files.push(path);
		}
		return files;
	}

	it("never reads userAgent or userAgentData in billing-core, React, Vue or Svelte sources", () => {
		for (const name of ["billing-core", "react", "vue", "svelte"]) {
			const files = sourceFiles(join(packagesDir, name, "src"));
			expect(files.length).toBeGreaterThan(0);
			const offenders = files.filter((file) =>
				/userAgent/.test(readFileSync(file, "utf8")),
			);
			expect(offenders).toEqual([]);
		}
	});

	it("keeps the wallet contract module free of imports", () => {
		const path = join(packagesDir, "billing-core", "src", "wallet.ts");
		const { module, errors } = parseSync(path, readFileSync(path, "utf8"));
		expect(errors).toEqual([]);
		expect(module.staticImports).toEqual([]);
		expect(module.dynamicImports).toEqual([]);
		expect(
			module.staticExports.some((statement) =>
				statement.entries.some((entry) => entry.moduleRequest !== null),
			),
		).toBe(false);
	});

	it("holds no hardcoded explorer URLs in billing-core, React, Vue or Svelte sources", () => {
		const explorerHost =
			/etherscan\.io|basescan\.org|arbiscan\.io|polygonscan\.com|solscan\.io|blockscout\.com/i;
		for (const name of ["billing-core", "react", "vue", "svelte"]) {
			const files = sourceFiles(join(packagesDir, name, "src"));
			expect(files.length).toBeGreaterThan(0);
			const offenders = files.filter((file) =>
				explorerHost.test(readFileSync(file, "utf8")),
			);
			expect(offenders).toEqual([]);
		}
	});

	it("never requests wallet message signing or shows exchange-rate quotes in Checkout sources", () => {
		const forbidden =
			/personal_sign|eth_sign\b|signMessage|Confirm the sending wallet|(?:exchange|fx|conversion)[_ -]?(?:rate|quote)|(?:rate|quote)[_ -]?of[_ -]?exchange/i;
		expect(forbidden.test("Exchange rate")).toBe(true);
		expect(forbidden.test("fx_quote")).toBe(true);
		expect(forbidden.test("network.quote")).toBe(false);
		for (const name of ["billing-core", "react", "vue", "svelte"]) {
			const files = sourceFiles(join(packagesDir, name, "src")).filter(
				(file) => !file.includes("/vendor/"),
			);
			expect(files.length).toBeGreaterThan(0);
			const offenders = files.filter((file) =>
				forbidden.test(readFileSync(file, "utf8")),
			);
			expect(offenders).toEqual([]);
		}
	});

	it("keeps payer proofs out of the server: no prove_payer route, payer proof table or ownership check", () => {
		const forbidden = /prove_payer|payer_proofs|verifyOwnership|signMessage/;
		const files = sourceFiles(join(packagesDir, "senly", "src"));
		expect(files.length).toBeGreaterThan(0);
		const offenders = files.filter((file) =>
			forbidden.test(readFileSync(file, "utf8")),
		);
		expect(offenders).toEqual([]);
	});
});
