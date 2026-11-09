import { ApiError } from "@senly/errors";
import { InvoiceStatus, RefundStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { invoiceLifecycle } from "../src/invoice/invoice.transition.machine.js";
import { defineLifecycle, UNMAPPED_REFUSAL } from "../src/lifecycle.js";
import { refundLifecycle } from "../src/refund/refund.transition.machine.js";

describe("defineLifecycle", () => {
	it("lists the statuses an event is allowed from, evaluating guards with the event", () => {
		expect(refundLifecycle.sources({ type: "CANCEL" })).toEqual([
			RefundStatus.PENDING,
			RefundStatus.FAILED,
		]);
		expect(
			refundLifecycle.sources({
				type: "CANCEL",
				reversalClaimedByAnotherRefund: true,
			}),
		).toEqual([
			RefundStatus.PENDING,
			RefundStatus.PROCESSING,
			RefundStatus.FAILED,
		]);
	});

	it("returns no sources for an event no status accepts", () => {
		expect(
			invoiceLifecycle
				.sources({ type: "FINALIZE" })
				.includes(InvoiceStatus.PAID),
		).toBe(false);
	});

	it("agrees with can() for every status and event", () => {
		for (const event of [
			{ type: "FINALIZE" },
			{ type: "PAY" },
			{ type: "VOID" },
			{ type: "MARK_UNCOLLECTIBLE" },
		] as const) {
			const sources = invoiceLifecycle.sources(event);
			for (const status of invoiceLifecycle.statuses) {
				expect(invoiceLifecycle.can(status, event)).toBe(
					sources.includes(status),
				);
			}
		}
	});

	it("rejects a value that is not a status, including Object.prototype keys", () => {
		for (const value of ["bogus", "toString", "constructor"]) {
			expect(() =>
				invoiceLifecycle.transition(value as InvoiceStatus, { type: "PAY" }),
			).toThrow(
				expect.objectContaining({ errorCode: "INVALID_STATUS" }) as Error,
			);
		}
	});

	it("describes the machine as plain data with guard names and final states", () => {
		const graph = refundLifecycle.graph();
		expect(graph.id).toBe("refund");
		expect(graph.initial).toBe(RefundStatus.PENDING);
		expect(graph.createdIn).toEqual([
			RefundStatus.PENDING,
			RefundStatus.PROCESSING,
			RefundStatus.SUCCEEDED,
		]);
		expect(JSON.parse(JSON.stringify(graph))).toEqual(graph);

		const processing = graph.states.find(
			(state) => state.status === RefundStatus.PROCESSING,
		);
		expect(processing?.on).toContainEqual({
			event: "CANCEL",
			target: RefundStatus.CANCELED,
			guard: "reversalClaimedByAnotherRefund",
			description:
				"the caller cancels the refund after M-PESA reports another refund already reversed the payment",
		});
		expect(
			graph.states.filter((state) => state.final).map((state) => state.status),
		).toEqual([RefundStatus.SUCCEEDED, RefundStatus.CANCELED]);
	});

	it("throws ApiError with the status in details for a 409 refusal", () => {
		try {
			refundLifecycle.transition(RefundStatus.PROCESSING, { type: "PROCESS" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			expect((error as ApiError).statusCode).toBe(409);
			expect((error as ApiError).errorCode).toBe("REFUND_ALREADY_PROCESSING");
		}
	});

	it("lists the error map as plain data, matching what transition() throws", () => {
		const refusals = refundLifecycle.refusals();
		expect(JSON.parse(JSON.stringify(refusals))).toEqual(refusals);
		expect(refusals).toContainEqual({
			event: "PROCESS",
			status: RefundStatus.PROCESSING,
			code: "REFUND_ALREADY_PROCESSING",
			httpStatus: 409,
			message:
				"Refund is already being processed. Wait for the provider to respond.",
		});
		for (const refusal of refusals) {
			expect(() =>
				refundLifecycle.transition(refusal.status, { type: refusal.event }),
			).toThrow(
				expect.objectContaining({
					errorCode: refusal.code,
					statusCode: refusal.httpStatus,
					message: refusal.message,
				}) as Error,
			);
		}
	});

	it("lists no refusals for a lifecycle without an error map", () => {
		const bare = defineLifecycle<RefundStatus, { type: "PROCESS" }>({
			machine: refundLifecycle.machine,
			name: "refund",
			subject: "a refund",
		});
		expect(bare.refusals()).toEqual([]);
		expect(() =>
			bare.transition(RefundStatus.SUCCEEDED, { type: "PROCESS" }),
		).toThrow(
			expect.objectContaining({
				errorCode: UNMAPPED_REFUSAL.code,
				statusCode: UNMAPPED_REFUSAL.httpStatus,
			}) as Error,
		);
	});
});
