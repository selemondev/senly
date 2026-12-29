import { expect, test } from "vitest";

import { defineProviderError } from "../src/errors";
import type { Registration } from "../src/payments/binding";
import { bind } from "../src/payments/binding";
import type { MaintenancePorts } from "../src/payments/maintenance";
import { createMaintenance } from "../src/payments/maintenance";

const source = {
	registration: "primary",
	providerId: "bank",
	mode: "test",
	account: "account-1",
	merchant: "merchant-1",
	testClock: "clock-1",
} as const;
const signal = new AbortController().signal;
const balanceRequest = { ...source, reference: "balance-1" };
const errors = defineProviderError("bank", {
	balance: {
		code: "UNAVAILABLE",
		message: "Balance unavailable.",
		action: "Retry later.",
		match: { balance: ["46"] },
	},
	destination: {
		code: "BLOCKED",
		message: "Address blocked.",
		action: "Choose a different address.",
		match: { refund: ["46"] },
	},
});

function setup(maintenance?: MaintenancePorts, active = true) {
	const entry: Registration = {
		source,
		active,
		name: "Bank",
		errorFor: errors.resolve,
		provider: {
			id: source.providerId,
			key: source.registration,
			mode: source.mode,
			account: source.account,
			checkout: { experience: "default" },
			methods: {
				wire: {
					name: "Wire",
					flow: "HOSTED",
					type: "bank",
					currencies: ["KES"],
				},
			},
			callbacks: [],
			maintenance,
		},
	};
	const charge = {
		reference: "order-1",
		idempotencyKey: "request-1",
		money: { amount: 150000, currency: "KES" },
		payer: { address: "buyer" },
	} as const;
	const payment = {
		...charge,
		binding: bind(entry, "collect", ["wire"], charge),
	};
	const operations = createMaintenance(
		new Map([[source.registration, entry]]),
		() => {},
	);
	return { operations, payment };
}

test("maintenance requests reject a foreign scope or tampered payer before contacting the provider", async () => {
	const { operations, payment } = setup();
	for (const patch of [
		{ merchant: "other" },
		{ providerId: "other" },
		{ mode: "live" } as const,
		{ testClock: null },
		{ account: "other" },
	]) {
		await expect(
			operations.balance({ ...balanceRequest, ...patch }, signal),
		).rejects.toThrow("source mismatch");
	}
	await expect(
		operations.checkDestination(
			{
				payment: { ...payment, payer: { address: "swapped" } },
				destination: "swapped",
			},
			signal,
		),
	).rejects.toThrow("binding mismatch");
});

test("a correlated balance needs evidence and a valid originator if supplied", async () => {
	const missing = setup({
		balanceCallback: "report",
		// @ts-expect-error A confirmed balance request on a correlated route requires evidence.
		async balance() {
			return { type: "started", providerReference: "issued" };
		},
	});
	const malformed = setup({
		balanceCallback: "report",
		async balance() {
			return {
				type: "started",
				providerReference: "issued",
				evidence: "confirmation",
				reference: " ",
			};
		},
	});
	for (const { operations } of [missing, malformed])
		expect(await operations.balance(balanceRequest, signal)).toEqual({
			type: "outcome_unknown",
		});
});

test("unsupported or inconclusive checks cannot approve settlement or destination", async () => {
	const { operations, payment } = setup();
	expect(await operations.health(source, signal)).toEqual({
		status: "inconclusive",
		holdSettlement: true,
	});
	expect(await operations.balance(balanceRequest, signal)).toMatchObject({
		type: "refused",
		error: { code: "BALANCE_UNAVAILABLE" },
	});
	expect(
		await operations.checkDestination(
			{ payment, destination: "buyer" },
			signal,
		),
	).toMatchObject({ type: "refused" });
	const malformed = setup({
		health: async () =>
			JSON.parse('{"status":"unknown","holdSettlement":false}'),
		checkDestination: async () =>
			JSON.parse(
				'{"type":"accepted","address":"buyer","matchesPayer":"false"}',
			),
	});
	expect(await malformed.operations.health(source, signal)).toEqual({
		status: "inconclusive",
		holdSettlement: true,
	});
	expect(
		await malformed.operations.checkDestination(
			{ payment, destination: "buyer" },
			signal,
		),
	).toMatchObject({ type: "refused" });
});

test.each([
	"Bearer private-value",
	"failure\nprivate",
	"X".repeat(97),
	{ message: "private" },
])(
	"a failed network check omits an invalid diagnostic code %j",
	async (code) => {
		const { operations } = setup({
			health: async () =>
				JSON.parse(
					JSON.stringify({ status: "failed", holdSettlement: true, code }),
				),
		});
		expect(await operations.health(source, signal)).toEqual({
			status: "failed",
			holdSettlement: true,
		});
	},
);

test("maintenance exposes only the checked response fields", async () => {
	const { operations, payment } = setup({
		health: async ({ network }) => ({
			status: network === "wire" ? "passed" : "failed",
			holdSettlement: false,
			secret: "hidden",
		}),
		balance: async ({ reference }) => ({
			type: "started",
			providerReference: reference,
			secret: "hidden",
		}),
		checkDestination: async ({ destination, payer }) => ({
			type: "accepted",
			address: destination,
			matchesPayer: destination === payer.address,
			secret: "hidden",
		}),
	});
	expect(
		await operations.health({ ...source, network: "wire" }, signal),
	).toEqual({ status: "passed", holdSettlement: false });
	expect(await operations.balance(balanceRequest, signal)).toEqual({
		type: "started",
		providerReference: "balance-1",
	});
	expect(
		await operations.checkDestination(
			{ payment, destination: "buyer" },
			signal,
		),
	).toEqual({ type: "accepted", address: "buyer", matchesPayer: true });
});

test("balance and destination refusals use separate provider error mappings", async () => {
	const refusal = async () =>
		({ type: "refused", providerCode: "46" }) as const;
	const { operations, payment } = setup({
		balance: refusal,
		checkDestination: refusal,
	});
	expect(await operations.balance(balanceRequest, signal)).toEqual({
		type: "refused",
		error: errors.balance(),
	});
	expect(
		await operations.checkDestination(
			{ payment, destination: "other" },
			signal,
		),
	).toEqual({ type: "refused", error: errors.destination() });
});

test("a retired registration cannot issue a new balance request", async () => {
	let sent = 0;
	const { operations } = setup(
		{
			balance: async () => {
				sent++;
				return { type: "started", providerReference: "test" };
			},
		},
		false,
	);
	expect(await operations.balance(balanceRequest, signal)).toMatchObject({
		type: "refused",
	});
	expect(sent).toBe(0);
});

test("a lost balance response is distinct from cancellation before dispatch", async () => {
	const { operations } = setup({
		balance: async () => {
			throw new Error("private transport detail");
		},
	});
	expect(await operations.balance(balanceRequest, AbortSignal.abort())).toEqual(
		{ type: "not_sent", reason: "request_not_sent" },
	);
	expect(await operations.balance(balanceRequest, signal)).toEqual({
		type: "outcome_unknown",
	});
});
