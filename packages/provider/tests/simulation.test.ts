import { describe, expect, test } from "vitest";

import {
	definePaymentMethod,
	definePaymentProvider,
	type PromptSimulation,
	type SendInput,
} from "../src";
import { createProviderSandbox, simulator } from "../src/testing";

const mobile = {
	name: "Phone",
	type: "mobile_money",
	currencies: ["KES"],
	flow: "PUSH_PROMPT",
} as const;
const fixture = () => ({
	outcome: (_payer: string) => "cancelled" as const,
	failures: {
		insufficient_funds: "1",
		no_response: "1037",
		cancelled: "1032",
		wrong_pin: "2001",
	},
	transfer: { accepted: "0", invalidAccount: "12", invalidAmount: "13" },
});

function factory(simulation: PromptSimulation) {
	return definePaymentProvider({
		id: "example",
		name: "Example",
		version: 1,
		methods: { mobile: { ...mobile, simulation } },
		callbacks: { result: { type: "event", method: "POST", path: "/result" } },
		create() {
			throw new Error("Simulation must not connect to a provider.");
		},
	});
}

test("JavaScript callers cannot attach a prompt simulation to other flows", () => {
	for (const flow of ["HOSTED", "POPUP", "PAYER_TRANSFER"]) {
		const method = { ...mobile, simulation: fixture() };
		Reflect.set(method, "flow", flow);
		expect(() => definePaymentMethod(method)).toThrow(TypeError);
	}
});

test("JavaScript callers must supply complete nonempty simulation codes and a callable outcome", () => {
	const valid = fixture();
	for (const simulation of [
		null,
		{},
		{ ...valid, outcome: "cancelled" },
		{ ...valid, refundStep: { KES: 0 } },
		{ ...valid, refundStep: { USD: 1 } },
		{ ...valid, failures: { ...valid.failures, no_response: "  " } },
		{ ...valid, refundFailures: { cancelled: "2" } },
		{ ...valid, payoutFailures: { ...valid.failures, wrong_pin: " " } },
		{ ...valid, failures: { cancelled: "2" } },
		{ ...valid, transfer: null },
		{ ...valid, transfer: { ...valid.transfer, closedAccount: "  " } },
		{ ...valid, transfer: { ...valid.transfer, accepted: " " } },
		{ ...valid, transfer: { accepted: "0", invalidAccount: "1" } },
	]) {
		const method = { ...mobile };
		Reflect.set(method, "simulation", simulation);
		expect(() => definePaymentMethod(method)).toThrow(TypeError);
	}
});

test("selecting a channel keeps an immutable snapshot of the original outcomes and codes", () => {
	const fixtureData = fixture();
	const original = {
		...fixtureData,
		refundFailures: { ...fixtureData.failures },
		payoutFailures: { ...fixtureData.failures },
		refundStep: { KES: 100 },
		transfer: { ...fixtureData.transfer, closedAccount: "14" },
	};
	const provider = factory(original);
	original.transfer.closedAccount = "00";
	original.refundFailures.insufficient_funds = "0";
	original.payoutFailures.wrong_pin = "0";
	original.refundStep.KES = 1;
	Reflect.set(original, "outcome", () => "success");
	original.failures.cancelled = "0";
	original.transfer.accepted = "99";
	const selected = provider({ channel: "mobile" }).methods.mobile!.simulation!;
	expect(selected.refundFailures?.insufficient_funds).toBe("1");
	expect(selected.payoutFailures?.wrong_pin).toBe("2001");
	expect(selected.refundStep?.KES).toBe(100);
	expect(selected.outcome("payer")).toBe("cancelled");
	expect(selected.failures.cancelled).toBe("1032");
	expect(selected.transfer?.accepted).toBe("0");
	expect(selected.transfer).toMatchObject({ closedAccount: "14" });
	expect(Reflect.set(selected, "outcome", () => "success")).toBe(false);
	expect(Reflect.set(selected.failures, "cancelled", "0")).toBe(false);
	expect(Reflect.set(selected.transfer!, "accepted", "99")).toBe(false);
});

test("an extra failure code cannot enable a new outcome from JavaScript", () => {
	const original = fixture();
	Reflect.set(original, "outcome", () => "foreign");
	Reflect.set(original.failures, "foreign", "0");
	const simulation = factory(original)().methods.mobile!.simulation!;
	expect(() => simulation.outcome("payer")).toThrow(TypeError);
});

test("a valid simulation with non-enumerable codes retains every required code", () => {
	const original = fixture();
	Object.defineProperty(original.failures, "cancelled", { enumerable: false });
	Object.defineProperty(original.transfer, "accepted", { enumerable: false });
	const simulation = factory(original)().methods.mobile!.simulation!;
	expect(simulation.failures.cancelled).toBe("1032");
	expect(simulation.transfer?.accepted).toBe("0");
});

test("providers may simulate prompts without supporting incoming transfers", () => {
	const { outcome, failures } = fixture();
	const simulation = factory({ outcome, failures })().methods.mobile!
		.simulation!;
	expect(simulation.transfer).toBeUndefined();
	expect(simulation.outcome("payer")).toBe("cancelled");
});

test("the clock-only simulator retains outcomes without callback routes or credentials", async () => {
	const provider = factory(fixture())();
	const clock = simulator(provider);
	expect(clock.testClockOnly).toBe(true);
	expect(clock.methods.mobile?.simulation?.outcome("payer")).toBe("cancelled");
	expect(clock.callbacks).toEqual({});
	expect(clock.config).toEqual({});
	expect(clock.inspect()).toEqual({ missing: [] });
	await expect(
		clock.connect({ mode: "test", baseURL: "https://merchant.example" }),
	).rejects.toThrow("test clocks");
	expect(provider.callbacks.result).toBeDefined();
});

test("a method without a prompt simulation cannot be enabled on clocks", () => {
	const provider = factory(fixture())();
	expect(() => simulator({ ...provider, methods: { mobile } })).toThrow(
		"simulation",
	);
});

describe("sandbox payments", () => {
	const makeBank = () =>
		createProviderSandbox({
			account: "merchant",
			nextAction: { type: "popup", accessCode: "abc" },
		});
	const payment: SendInput = {
		method: "card",
		reference: "r1",
		idempotencyKey: "k1",
		money: { currency: "USD", amount: 1500 },
		payer: { email: "john@example.com" },
	};
	const signal = new AbortController().signal;
	const time = new Date("2026-10-01T00:00:00Z");

	test("concurrent duplicate sends preserve one payment and all conflicting requests are refused", async () => {
		const bank = makeBank();
		bank.loseNextResponse();
		const sends = await Promise.all(
			Array.from({ length: 64 }, () => bank.collect.send(payment, signal)),
		);
		expect(sends.filter((s) => s.type === "outcome_unknown")).toHaveLength(1);
		for (const send of sends) {
			if (send.type === "outcome_unknown") continue;
			expect(send).toEqual({
				type: "started",
				providerReference: "sandbox-r1",
				nextAction: { type: "popup", accessCode: "abc" },
			});
		}
		const edits: Partial<SendInput>[] = [
			{ reference: "r2" },
			{ idempotencyKey: "k2" },
			{ method: "other" },
			{ payer: { email: "sue@example.com" } },
			{ payer: { ...payment.payer, phone: "+254712345678" } },
			{ payer: { ...payment.payer, address: "other" } },
			{ money: { currency: "KES", amount: 1500 } },
			{ money: { currency: "USD", amount: 100 } },
		];
		for (const edit of edits) {
			expect(await bank.collect.send({ ...payment, ...edit }, signal)).toEqual({
				type: "refused",
				providerCode: "idempotency_conflict",
			});
		}
		for (const [reference, providerReference, status] of [
			["r2", null, "not_found"],
			["r1", "wrong", "not_found"],
			["r1", null, "pending"],
		] as const) {
			expect(
				await bank.collect.query({ reference, providerReference }, signal),
			).toEqual({ status });
		}
	});

	test("a provider checkout retry keeps its original channel selection", async () => {
		const bank = makeBank();
		const request = {
			reference: payment.reference,
			idempotencyKey: payment.idempotencyKey,
			money: payment.money,
			payer: payment.payer,
			channel: ["card", "wallet"],
		};
		const first = await bank.collect.send(request, signal);
		expect(first.type).toBe("started");
		expect(await bank.collect.send(structuredClone(request), signal)).toEqual(
			first,
		);
		expect(
			await bank.collect.send({ ...request, channel: ["wallet"] }, signal),
		).toEqual({
			type: "refused",
			providerCode: "idempotency_conflict",
		});
	});

	test("a duplicate confirmation preserves the receipt and a transaction cannot pay two references", async () => {
		const bank = makeBank();
		await bank.collect.send(payment, signal);
		await bank.collect.send(
			{ ...payment, reference: "r2", idempotencyKey: "k2" },
			signal,
		);
		expect(() => bank.confirm("missing", "t1", time)).toThrow();
		expect(() => bank.confirm("r1", "t1", new Date(NaN))).toThrow(TypeError);
		bank.confirm("r1", "t1", time);
		bank.confirm("r1", "t1", new Date(0));
		expect(() => bank.confirm("r1", "t2", time)).toThrow();
		expect(() => bank.confirm("r2", "t1", time)).toThrow();
		expect(
			await bank.collect.query(
				{ reference: "r2", providerReference: null },
				signal,
			),
		).toEqual({ status: "pending" });
		bank.confirm("r2", "t2", time);
		const query = { reference: "r1", providerReference: null };
		const receipt = await bank.collect.query(query, signal);
		if (receipt.status !== "succeeded") throw new Error("No receipt");
		receipt.occurredAt.setTime(0);
		expect(await bank.collect.query(query, signal)).toEqual({
			status: "succeeded",
			reference: "r1",
			providerReference: "sandbox-r1",
			channel: "card",
			transactionId: "t1",
			account: "merchant",
			money: { currency: "USD", amount: 1500 },
			occurredAt: time,
		});
	});
});
