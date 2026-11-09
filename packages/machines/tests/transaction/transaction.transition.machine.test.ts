import { TransactionStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionTransaction,
	transactionLifecycle,
	transitionTransaction,
} from "../../src/transaction/transaction.transition.machine.js";

const reported = [
	TransactionStatus.COMPLETED,
	TransactionStatus.FAILED,
	TransactionStatus.REVERSED,
] as const;

describe("transactionLifecycle", () => {
	it("reverses only a completed transaction", () => {
		expect(
			transitionTransaction(TransactionStatus.COMPLETED, { type: "REVERSE" }),
		).toBe(TransactionStatus.REVERSED);
		expect(transactionLifecycle.sources({ type: "REVERSE" })).toEqual([
			TransactionStatus.COMPLETED,
		]);
		for (const status of [
			TransactionStatus.PENDING,
			TransactionStatus.FAILED,
			TransactionStatus.REVERSED,
		]) {
			expect(canTransitionTransaction(status, { type: "REVERSE" })).toBe(false);
		}
	});

	it("moves any transaction to the status the provider reports", () => {
		for (const from of transactionLifecycle.statuses) {
			for (const status of reported) {
				expect(
					transitionTransaction(from, {
						type: "PROVIDER_STATUS_REPORTED",
						status,
					}),
				).toBe(status);
			}
		}
		for (const status of reported) {
			expect(
				transactionLifecycle.sources({
					type: "PROVIDER_STATUS_REPORTED",
					status,
				}),
			).toEqual(transactionLifecycle.statuses);
		}
	});

	it("starts COMPLETED, the only status a transaction is created in", () => {
		expect(transactionLifecycle.graph().initial).toBe(
			TransactionStatus.COMPLETED,
		);
	});
});
