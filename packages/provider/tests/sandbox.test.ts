import { expect, test } from "vitest";

import type { SendInput } from "../src";
import { createProviderSandbox } from "../src/testing";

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
	expect(
		await bank.collect.query(
			{ reference: "r2", providerReference: null },
			signal,
		),
	).toEqual({ status: "not_found" });
	expect(
		await bank.collect.query(
			{ reference: "r1", providerReference: "wrong" },
			signal,
		),
	).toEqual({ status: "not_found" });
	expect(
		await bank.collect.query(
			{ reference: "r1", providerReference: null },
			signal,
		),
	).toEqual({ status: "pending" });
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
