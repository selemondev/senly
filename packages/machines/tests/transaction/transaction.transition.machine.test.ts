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

	it("moves a pending or failed transaction to the status the provider reports", () => {
		for (const from of [
			TransactionStatus.PENDING,
			TransactionStatus.FAILED,
		] as const) {
			for (const status of reported) {
				expect(
					transitionTransaction(from, {
						type: "PROVIDER_STATUS_REPORTED",
						status,
					}),
				).toBe(status);
			}
		}
		expect(
			transactionLifecycle.sources({
				type: "PROVIDER_STATUS_REPORTED",
				status: TransactionStatus.COMPLETED,
			}),
		).toEqual([
			TransactionStatus.PENDING,
			TransactionStatus.COMPLETED,
			TransactionStatus.FAILED,
		]);
		expect(
			transactionLifecycle.sources({
				type: "PROVIDER_STATUS_REPORTED",
				status: TransactionStatus.FAILED,
			}),
		).toEqual([TransactionStatus.PENDING, TransactionStatus.FAILED]);
		expect(
			transactionLifecycle.sources({
				type: "PROVIDER_STATUS_REPORTED",
				status: TransactionStatus.REVERSED,
			}),
		).toEqual(transactionLifecycle.statuses);
	});

	it("keeps a COMPLETED transaction completed unless the provider reports it reversed", () => {
		expect(
			transitionTransaction(TransactionStatus.COMPLETED, {
				type: "PROVIDER_STATUS_REPORTED",
				status: TransactionStatus.COMPLETED,
			}),
		).toBe(TransactionStatus.COMPLETED);
		expect(
			transitionTransaction(TransactionStatus.COMPLETED, {
				type: "PROVIDER_STATUS_REPORTED",
				status: TransactionStatus.REVERSED,
			}),
		).toBe(TransactionStatus.REVERSED);
		expect(
			canTransitionTransaction(TransactionStatus.COMPLETED, {
				type: "PROVIDER_STATUS_REPORTED",
				status: TransactionStatus.FAILED,
			}),
		).toBe(false);
		expect(() =>
			transitionTransaction(TransactionStatus.COMPLETED, {
				type: "PROVIDER_STATUS_REPORTED",
				status: TransactionStatus.FAILED,
			}),
		).toThrow();
	});

	it("never moves a REVERSED transaction back on a provider report", () => {
		for (const status of [
			TransactionStatus.COMPLETED,
			TransactionStatus.FAILED,
		] as const) {
			expect(
				canTransitionTransaction(TransactionStatus.REVERSED, {
					type: "PROVIDER_STATUS_REPORTED",
					status,
				}),
			).toBe(false);
		}
	});

	it("starts COMPLETED, the only status a transaction is created in", () => {
		expect(transactionLifecycle.graph().initial).toBe(
			TransactionStatus.COMPLETED,
		);
	});
});
