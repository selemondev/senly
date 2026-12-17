import { describe, expect, it, vi } from "vitest";

import type { PayoutDetail } from "../src/lanes/domain/contract";
import {
	cancelPayout,
	createPayout,
	processPayout,
	readAccountBalance,
	requestAccountBalance,
} from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";
import { rejection } from "./support/rejection";

const PAYOUT_ID = "po_0199a0a0-0000-7000-8000-000000000060";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000061";

const detailOf = vi.fn(async (payoutId: string): Promise<PayoutDetail> =>
	// SAFETY: Payout write functions return detailOf's result directly; tests assert only the payout.id marker.
	Object.assign({} as PayoutDetail, {
		// SAFETY: Minimal payout marker holding only id for exact pass-through equality assertions.
		payout: Object.assign({} as PayoutDetail["payout"], { id: payoutId }),
	}),
);

const sdkError = (errorCode: string): Error =>
	Object.assign(new Error(errorCode), { errorCode });

const apiWith = (
	payouts: Partial<
		Record<"create" | "process" | "cancel", DomainWriteCallable>
	> = {},
	extra: Partial<DomainWriteCallables> = {},
): DomainWriteCallables => {
	const answer: DomainWriteCallable = async () => ({ id: PAYOUT_ID });
	// SAFETY: Payout write tests only invoke payouts and optional balance callables on DomainWriteCallables.
	return Object.assign({} as DomainWriteCallables, {
		payouts: {
			create: payouts.create ?? answer,
			process: payouts.process ?? answer,
			cancel: payouts.cancel ?? answer,
		},
		...extra,
	} satisfies Partial<DomainWriteCallables>);
};

describe("createPayout", () => {
	it("sends the amount, customer and description with the idempotency key", async () => {
		const create = vi.fn<DomainWriteCallable>(async () => ({ id: PAYOUT_ID }));

		const created = await createPayout(
			apiWith({ create }),
			{
				customerId: CUSTOMER_ID,
				currency: "KES",
				amount: 150_000,
				description: " Refund ",
				idempotencyKey: "key-1",
			},
			detailOf,
		);

		expect(create).toHaveBeenCalledWith({
			body: {
				customer_id: CUSTOMER_ID,
				currency: "KES",
				amount: 150_000,
				description: "Refund",
			},
			headers: { "idempotency-key": "key-1" },
		});
		expect(detailOf).toHaveBeenCalledWith(PAYOUT_ID);
		expect(created).toEqual({ payout: { id: PAYOUT_ID } });
	});

	it("omits a missing description", async () => {
		const create = vi.fn<DomainWriteCallable>(async () => ({ id: PAYOUT_ID }));

		await createPayout(
			apiWith({ create }),
			{
				customerId: CUSTOMER_ID,
				currency: "KES",
				amount: 100,
				idempotencyKey: "key-2",
			},
			detailOf,
		);

		expect(create.mock.calls[0]?.[0].body).toEqual({
			customer_id: CUSTOMER_ID,
			currency: "KES",
			amount: 100,
		});
	});

	it("refuses a zero amount before calling the instance", async () => {
		const create = vi.fn<DomainWriteCallable>();

		const error = await rejection(() =>
			createPayout(
				apiWith({ create }),
				{
					customerId: CUSTOMER_ID,
					currency: "KES",
					amount: 0,
					idempotencyKey: "key-3",
				},
				detailOf,
			),
		);

		expect(error.code).toBe("invalid_input");
		expect(create).not.toHaveBeenCalled();
	});

	it.each([
		["PAYOUT_RECIPIENT_MISSING", "payout_recipient_missing"],
		["PAYOUT_AMOUNT_OFF_STEP", "payout_amount_not_whole"],
		["PAYOUT_NOT_AUTHORIZED", "payout_not_authorized"],
		["PAYOUT_AMOUNT_ABOVE_LIMIT", "payout_amount_above_limit"],
		["PAYOUT_DAILY_LIMIT_EXCEEDED", "payout_daily_limit_exceeded"],
		["CUSTOMER_NOT_FOUND", "unknown_customer"],
	])("maps %s to %s", async (sdkCode, code) => {
		const error = await rejection(() =>
			createPayout(
				apiWith({
					create: async () => {
						throw sdkError(sdkCode);
					},
				}),
				{
					customerId: CUSTOMER_ID,
					currency: "KES",
					amount: 100,
					idempotencyKey: "key-4",
				},
				detailOf,
			),
		);

		expect(error.code).toBe(code);
	});

	it("asks for a newer @senly/core when the instance has no payouts resource", async () => {
		const error = await rejection(() =>
			createPayout(
				// SAFETY: Simulates an older @senly/core instance without a payouts resource on $api.
				{} as DomainWriteCallables,
				{
					customerId: CUSTOMER_ID,
					currency: "KES",
					amount: 100,
					idempotencyKey: "key-5",
				},
				detailOf,
			),
		);

		expect(error.code).toBe("invalid_input");
		expect(error.message).toMatch(/Upgrade @senly\/core/);
	});
});

describe("processPayout and cancelPayout", () => {
	it("process passes the payout id as a path param", async () => {
		const process = vi.fn<DomainWriteCallable>(async () => ({ id: PAYOUT_ID }));

		await processPayout(apiWith({ process }), PAYOUT_ID, detailOf);

		expect(process).toHaveBeenCalledWith({ params: { id: PAYOUT_ID } });
	});

	it("cancel passes the payout id as a path param", async () => {
		const cancel = vi.fn<DomainWriteCallable>(async () => ({ id: PAYOUT_ID }));

		await cancelPayout(apiWith({ cancel }), PAYOUT_ID, detailOf);

		expect(cancel.mock.calls[0]?.[0].params).toEqual({ id: PAYOUT_ID });
	});

	it.each([
		["PAYOUT_ALREADY_PROCESSING", "payout_already_processing"],
		["PAYOUT_ALREADY_SUCCEEDED", "payout_status_changed"],
		["PAYOUT_ALREADY_FAILED", "payout_status_changed"],
		["PAYOUT_ALREADY_CANCELED", "payout_status_changed"],
		["PAYMENT_CAPABILITY_UNSUPPORTED", "payout_initiator_not_configured"],
		["PAYOUT_PROVIDER_BALANCE_INSUFFICIENT", "payout_balance_insufficient"],
		["PAYOUT_NOT_FOUND", "unknown_payout"],
	])("maps %s on process to %s", async (sdkCode, code) => {
		const error = await rejection(() =>
			processPayout(
				apiWith({
					process: async () => {
						throw sdkError(sdkCode);
					},
				}),
				PAYOUT_ID,
				detailOf,
			),
		);

		expect(error.code).toBe(code);
	});

	it("refuses an id that is not a payout id", async () => {
		const process = vi.fn<DomainWriteCallable>();

		const error = await rejection(() =>
			processPayout(apiWith({ process }), "cn_1", detailOf),
		);

		expect(error.code).toBe("unknown_payout");
		expect(process).not.toHaveBeenCalled();
	});
});

describe("provider account balance", () => {
	it("reads the latest balance with ISO times and minor-unit amounts", async () => {
		const latestAccountBalance = vi.fn<DomainWriteCallable>(async () => ({
			object: "account_balance",
			app: "b2c",
			read_at: 1_794_000_000,
			completed_at: 1_793_999_990,
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 5_000_000 },
			],
		}));

		const snapshot = await readAccountBalance(
			apiWith({}, { latestAccountBalance }),
			"b2c",
		);

		expect(latestAccountBalance).toHaveBeenCalledWith({
			query: { app: "b2c" },
		});
		expect(snapshot).toEqual({
			app: "b2c",
			readAt: "2026-11-06T21:20:00.000Z",
			completedAt: "2026-11-06T21:19:50.000Z",
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 5_000_000 },
			],
		});
	});

	it("keeps null times when no balance has been answered yet", async () => {
		// SAFETY: readAccountBalance only invokes latestAccountBalance on DomainWriteCallables.
		const api: DomainWriteCallables = Object.assign(
			{} as DomainWriteCallables,
			{
				latestAccountBalance: async () => ({
					read_at: null,
					completed_at: null,
					accounts: [],
				}),
			} satisfies Partial<DomainWriteCallables>,
		);
		const snapshot = await readAccountBalance(api);

		expect(snapshot).toEqual({
			app: null,
			readAt: null,
			completedAt: null,
			accounts: [],
		});
	});

	it("requests a fresh balance for the chosen app", async () => {
		const accountBalance = vi.fn<DomainWriteCallable>(async () => ({
			object: "account_balance_request",
			requested_at: 1_794_000_000,
		}));

		const requested = await requestAccountBalance(
			apiWith({}, { accountBalance }),
			"b2c",
		);

		expect(accountBalance).toHaveBeenCalledWith({ body: { app: "b2c" } });
		expect(requested).toEqual({ requestedAt: "2026-11-06T21:20:00.000Z" });
	});

	it("maps a missing initiator to the payout setup error", async () => {
		// SAFETY: requestAccountBalance only invokes accountBalance on DomainWriteCallables.
		const api: DomainWriteCallables = Object.assign(
			{} as DomainWriteCallables,
			{
				accountBalance: async () => {
					throw sdkError("PAYMENT_CAPABILITY_UNSUPPORTED");
				},
			} satisfies Partial<DomainWriteCallables>,
		);
		const error = await rejection(() => requestAccountBalance(api));

		expect(error.code).toBe("payout_initiator_not_configured");
	});

	it("asks for a newer @senly/core when the instance cannot read balances", async () => {
		const error = await rejection(() =>
			// SAFETY: Simulates an older @senly/core instance without latestAccountBalance on $api.
			readAccountBalance({} as DomainWriteCallables),
		);

		expect(error.code).toBe("invalid_input");
	});
});
