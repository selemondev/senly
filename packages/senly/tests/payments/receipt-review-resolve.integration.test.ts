import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Currency } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import { z } from "zod";

import { router } from "@/core/api";
import { runWithClock } from "@/core/context/clock";
import { readCustomerBalance } from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	checkLedgerConservation,
	checkReceiptAllocationInvariants,
	reconcileInflows,
} from "@/core/ledger/ledger-reconciliation";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import {
	RELOCATED_TRANSFER_CONFLICT_CODE,
	RELOCATED_TRANSFER_REVIEW_REASON,
} from "@/core/payments/relocated-transfer";
import {
	amountMatchKey,
	createEvmTwin,
	EVM_PROVIDER_ID,
	findEvmNetworkById,
	type StablecoinTwinTransfer,
} from "@/core/providers/stablecoins";
import {
	handleObserve,
	handleReceiptRecheck,
	handleReceiptVerify,
} from "@/core/queue/workers/neutral-receipts";
import {
	operatorApprovalResponseSchema,
	paymentReceiptResponseSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { DbPaymentReceipt } from "@/core/types/db/schema/db";
import type {
	InternalQueues,
	PaymentJobData,
} from "@/core/types/queues.interface";
import type { Metadata } from "@/core/utils/metadata";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { Database } from "../../../cli/src/commands/database";
import { runChecks } from "../../../cli/src/commands/doctor";

const skip = integrationUnavailableReason();
const BASE_URL = "https://merchant.example.com";
const TREASURY_ADDRESS = "0x1111111111111111111111111111111111111111";
const SENDER_ADDRESS = "0x2222222222222222222222222222222222222222";
const USD_ASSET_ID = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const USD_ASSET_SYMBOL = "USDC";

const errorBodySchema = z.object({
	error: z.object({
		code: z.string(),
	}),
});

const nextActionAmountSchema = z.object({
	amount: z.string(),
});

const silentLogger = partialFake<PaymentContext["logger"]>({
	info: () => {},
	warn: () => {},
	error: () => {},
	set: () => {},
	logWarning: () => {},
	flush: async () => {},
});

const fixedClock = (at: Date) => ({
	now: () => new Date(at.getTime()),
	testClockId: null,
});

const runDoctorReceiptsCheck = async (
	kit: TestDatabase,
	referenceNow: Date,
) => {
	const dir = await mkdtemp(join(tmpdir(), "senly-doctor-receipt-resolve-"));
	const registryModule = resolve(
		import.meta.dirname,
		"../../src/schema-registry/index.ts",
	);
	try {
		await writeFile(
			join(dir, "billing.ts"),
			`import { compileSenlySchemaAtVersion } from ${JSON.stringify(registryModule)};\nexport const billing = { $schema: compileSenlySchemaAtVersion("2026-11-26"), options: { database: {} } };\n`,
		);
		const db: Database = {
			dialect: "postgres",
			query: async (sql, params) => {
				const result = await kit.pool.query(
					sql,
					params ? [...params] : undefined,
				);
				return { rows: result.rows };
			},
			withConnection: async (fn) =>
				fn(async (sql, params) => {
					const result = await kit.pool.query(
						sql,
						params ? [...params] : undefined,
					);
					return { rows: result.rows };
				}),
			close: async () => {},
		};
		const checks = await runChecks({
			cwd: dir,
			config: join(dir, "billing.ts"),
			deps: {
				openDatabase: async () => db,
				now: referenceNow,
			},
		});
		expect(checks.find((check) => check.id === "schema")?.status).toBe("pass");
		const receiptsCheck = checks.find((check) => check.id === "receipts");
		if (!receiptsCheck) {
			throw new Error("doctor did not return a receipts check");
		}
		return receiptsCheck;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
};

describe.skipIf(skip !== null)(
	"payment receipt review, resolve, and reassign_credit endpoints (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let handler: (request: Request) => Promise<Response>;
		const rechecks = new Map<string, string>();

		beforeAll(async () => {
			kit = await createTestDatabase();
			const context = partialFake<PaymentContext>({
				options: {
					version: DEFAULT_VERSION,
					rateLimit: { enabled: false },
				},
				version: DEFAULT_VERSION,
				appName: "receipt-review-test",
				secret: "receipt-review-test-secret-0123456789abcdef",
				baseURL: BASE_URL,
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: createTestPaymentRegistry().register(createEvmTwin()),
				internalQueues: partialFake<InternalQueues>({
					payment: partialFake({
						getJobState: async (id: string) =>
							rechecks.has(id) ? "delayed" : "unknown",
						add: async (
							_name: string,
							job: PaymentJobData,
							opts?: { jobId?: string },
						) => {
							if (job.type === "receipt_recheck" && opts?.jobId)
								rechecks.set(opts.jobId, job.data.receipt_id);
							return partialFake({});
						},
					}),
				}),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: silentLogger,
			});
			handler = router(context, { routeServerOnly: "all" }).handler;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			rechecks.clear();
		});

		let seq = 0;
		const nextSeq = () => {
			seq += 1;
			return seq;
		};

		const createCustomer = (label: string) => {
			const n = nextSeq();
			return kit.internalAdapter.createCustomer({
				email: `${label}-${n}@example.com`,
				first_name: label,
				phone_number: `+254708375${String(n).padStart(3, "0")}`,
			});
		};

		const insertReceipt = (overrides: {
			transId?: string;
			amount: number;
			currency?: Currency;
			provider?: string;
			network?: string;
			assetId?: string;
			assetAmount?: string;
			account?: string;
			payerIdentifier?: string | null;
			payerType?: "phone" | "address" | "account" | "unknown";
			occurredAt?: Date;
			status?: DbPaymentReceipt["status"];
			reviewReason?: string | null;
			raw?: Metadata;
		}) => {
			const n = nextSeq();
			const occurredAt =
				overrides.occurredAt ?? new Date("2026-11-26T10:00:00.000Z");
			const transId =
				overrides.transId ?? `0xreceipt${String(n).padStart(8, "0")}`;
			const currency = overrides.currency ?? Currency.USD;
			const provider = overrides.provider ?? EVM_PROVIDER_ID;
			const network = overrides.network ?? "base";
			const assetId = overrides.assetId ?? USD_ASSET_ID;
			const assetAmount =
				overrides.assetAmount ?? String(BigInt(overrides.amount) * 10_000n);
			const account = overrides.account ?? TREASURY_ADDRESS;
			const payerIdentifier =
				overrides.payerIdentifier === undefined
					? SENDER_ADDRESS
					: overrides.payerIdentifier;
			return getAdapterOperations(kit.adapter).create("payment_receipts", {
				provider,
				provider_transaction_id: transId,
				payment_reference: transId,
				external_reference: transId,
				amount: overrides.amount,
				currency,
				provider_transaction_time: "20261126100000",
				payer_phone_number: "",
				normalized_payer_phone_number: null,
				payer_is_masked: false,
				matched_invoice_id: null,
				payment_intent_id: null,
				transaction_record_id: null,
				raw: overrides.raw ?? {},
				simulated: false,
				status: overrides.status ?? "UNMATCHED",
				status_changes: [],
				review_reason: overrides.reviewReason ?? null,
				network,
				asset_id: assetId,
				asset_amount: assetAmount,
				payer_type: overrides.payerType ?? "address",
				payer_identifier: payerIdentifier,
				account,
				occurred_at: occurredAt,
				settled_at: null,
				settled_amount: null,
				settled_currency: null,
				created_at: occurredAt,
				updated_at: occurredAt,
			});
		};

		const insertTransferAttempt = async (overrides: {
			customerId: string;
			amount: number;
			assetAmount: bigint;
			assetOffset: bigint;
			status?:
				| "STARTED"
				| "PENDING"
				| "OUTCOME_UNKNOWN"
				| "SUCCEEDED"
				| "SUCCEEDED_LATE"
				| "FAILED"
				| "SUPERSEDED";
			createdAt?: Date;
			expiresAt?: Date;
			hintReference?: string | null;
			payerIdentifier?: string | null;
			claimedPayer?: string | null;
			raw?: Metadata;
			currency?: Currency;
			network?: string;
			assetId?: string;
			assetSymbol?: string;
			assetDecimals?: number;
		}) => {
			const createdAt =
				overrides.createdAt ?? new Date("2026-11-26T09:50:00.000Z");
			const expiresAt =
				overrides.expiresAt ?? new Date(createdAt.getTime() + 60 * 60_000);
			const currency = overrides.currency ?? Currency.USD;
			const network = overrides.network ?? "base";
			const assetId = overrides.assetId ?? USD_ASSET_ID;
			const assetSymbol = overrides.assetSymbol ?? USD_ASSET_SYMBOL;
			const assetDecimals = overrides.assetDecimals ?? 6;
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: overrides.amount,
				currency,
				customer_id: overrides.customerId,
				provider: EVM_PROVIDER_ID,
			});
			const attempt = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: EVM_PROVIDER_ID,
				network,
				flow: "PAYER_TRANSFER",
				status: overrides.status ?? "PENDING",
				amount: overrides.amount,
				currency,
				asset_id: assetId,
				asset_symbol: assetSymbol,
				asset_decimals: assetDecimals,
				asset_unit: currency,
				asset_amount: overrides.assetAmount,
				asset_offset: overrides.assetOffset,
				asset_amount_received: 0n,
				account: TREASURY_ADDRESS,
				payer_identifier: overrides.payerIdentifier ?? null,
				hint_reference: overrides.hintReference ?? null,
				next_action: {
					type: "send_transfer",
					network,
					asset_id: assetId,
					recipient: TREASURY_ADDRESS,
					amount: overrides.assetAmount.toString(),
					payment_uri: null,
					reference: null,
					expires_at: Math.floor(expiresAt.getTime() / 1000),
				},
				expires_at: expiresAt,
				raw: overrides.raw ?? {},
			});
			await kit.pool.query(
				"update payment_attempts set created_at = $1, updated_at = $1, claimed_payer = $3 where id = $2",
				[createdAt, stripPrefix(attempt.id), overrides.claimedPayer ?? null],
			);
			const group = await kit.internalAdapter.lockPaymentReservationGroup!({
				provider: EVM_PROVIDER_ID,
				network,
				account: TREASURY_ADDRESS,
				asset_id: assetId,
				step_amount: overrides.assetAmount - overrides.assetOffset,
			});
			await kit.internalAdapter.createPaymentAttemptMatchKey!({
				attempt_id: stripPrefix(attempt.id),
				provider: EVM_PROVIDER_ID,
				network,
				match_key: amountMatchKey({
					recipient: TREASURY_ADDRESS,
					assetId,
					amount: overrides.assetAmount,
				}),
				group_id: group.id,
				offset: overrides.assetOffset,
			});
			return { intent, attempt };
		};

		const apiRequest = async (
			method: string,
			path: string,
			options: { body?: Metadata; idempotencyKey?: string } = {},
		) => {
			const headers = new Headers({
				"content-type": "application/json",
			});
			if (options.idempotencyKey !== undefined) {
				headers.set("idempotency-key", options.idempotencyKey);
			}
			const init: RequestInit = { method, headers };
			if (options.body !== undefined) {
				init.body = JSON.stringify(options.body);
			}
			const response = await handler(new Request(`${BASE_URL}${path}`, init));
			const json: unknown = await response.json();
			return { status: response.status, json };
		};

		test("two concurrent resolves of one receipt return one 200 and one 409 PAYMENT_RECEIPT_NOT_REVIEWABLE", async () => {
			const customerA = await createCustomer("concurrent-a");
			const customerB = await createCustomer("concurrent-b");
			const receipt = await insertReceipt({ amount: 1_500 });
			const receiptId = addPrefix("payment_receipts", receipt.id);

			const [first, second] = await Promise.all([
				apiRequest("POST", `/payment_receipts/${receiptId}/resolve`, {
					idempotencyKey: "resolve-concurrent-1",
					body: {
						actor: "ops@example.com",
						action: "credit_customer",
						customer: customerA.id,
						note: "Crediting first caller",
					},
				}),
				apiRequest("POST", `/payment_receipts/${receiptId}/resolve`, {
					idempotencyKey: "resolve-concurrent-2",
					body: {
						actor: "ops@example.com",
						action: "credit_customer",
						customer: customerB.id,
						note: "Crediting second caller",
					},
				}),
			]);

			const statuses = [first.status, second.status].sort((a, b) => a - b);
			expect(statuses).toEqual([200, 409]);
			const conflict = first.status === 409 ? first : second;
			expect(errorBodySchema.parse(conflict.json).error.code).toBe(
				"PAYMENT_RECEIPT_NOT_REVIEWABLE",
			);

			const balA = await readCustomerBalance(
				getAdapterOperations(kit.adapter),
				customerA.id,
				Currency.USD,
			);
			const balB = await readCustomerBalance(
				getAdapterOperations(kit.adapter),
				customerB.id,
				Currency.USD,
			);
			expect(balA + balB).toBe(1_500);
		});

		test.each([
			{ moved: true, statuses: [200, 409], balance: 1_751 },
			{ moved: false, statuses: [200, 200], balance: 3_502 },
		])(
			"resolves equal USDC logs concurrently with a block change of $moved",
			async ({ moved, statuses, balance }) => {
				const customer = await createCustomer("equal-usdc-logs");
				const transaction = "0x" + "1".repeat(64);
				const receiptAt = (eventIndex: number, block: string) =>
					insertReceipt({
						amount: 1_751,
						transId: `${transaction}:${eventIndex}`,
						raw: {
							transaction,
							origin: {
								blockId: "0x" + block.repeat(64),
								eventIndex,
								source: 0,
								sources: 1,
							},
						},
					});
				const receipts = [
					await receiptAt(17, "a"),
					await receiptAt(18, moved ? "b" : "a"),
				];
				const results = await Promise.all(
					receipts.map((receipt) =>
						apiRequest(
							"POST",
							`/payment_receipts/${addPrefix("payment_receipts", receipt.id)}/resolve`,
							{
								idempotencyKey: `resolve-log-${receipt.id}`,
								body: {
									actor: "ops@example.com",
									action: "credit_customer",
									customer: customer.id,
									note: "Confirmed USDC transfer",
								},
							},
						),
					),
				);
				expect(
					results.map((result) => result.status).sort((a, b) => a - b),
				).toEqual(statuses);
				expect(
					await readCustomerBalance(
						getAdapterOperations(kit.adapter),
						customer.id,
						Currency.USD,
					),
				).toBe(balance);
			},
		);

		test("replaying the same Idempotency-Key returns the same response with no second effect", async () => {
			const customer = await createCustomer("idempotent");
			const receipt = await insertReceipt({ amount: 2_500 });
			const receiptId = addPrefix("payment_receipts", receipt.id);
			const payload: Metadata = {
				actor: "ops@example.com",
				action: "credit_customer",
				customer: customer.id,
				note: "Matched manually after customer support ticket",
			};

			const first = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{ idempotencyKey: "idem-resolve-replay-1", body: payload },
			);
			const replay = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{ idempotencyKey: "idem-resolve-replay-1", body: payload },
			);

			expect(first.status).toBe(200);
			expect(replay.status).toBe(200);
			expect(replay.json).toEqual(first.json);

			const balance = await readCustomerBalance(
				getAdapterOperations(kit.adapter),
				customer.id,
				Currency.USD,
			);
			expect(balance).toBe(2_500);

			const allocations = await getAdapterOperations(kit.adapter).findAll(
				"payment_receipt_allocations",
				[{ field: "receipt_id", value: receipt.id }],
			);
			expect(allocations).toHaveLength(1);
		});

		test("a receipt with two hinting attempts is refused without confirm_competing_hints: true and GET lists hinting_attempts and suggested_matches", async () => {
			const customerA = await createCustomer("hint-a");
			const customerB = await createCustomer("hint-b");
			const customerLate = await createCustomer("late-c");
			const occurredAt = new Date("2026-11-26T10:00:00.000Z");
			const txHash = "0xcompetinghint000000000000000000000000000001";
			const receipt = await insertReceipt({
				transId: txHash,
				amount: 770,
				assetAmount: "7700000",
				occurredAt,
			});
			const receiptId = addPrefix("payment_receipts", receipt.id);

			const firstAttempt = await insertTransferAttempt({
				customerId: customerA.id,
				amount: 775,
				assetAmount: 7_754_213n,
				assetOffset: 4_213n,
				createdAt: new Date("2026-11-26T09:50:00.000Z"),
				hintReference: txHash,
				claimedPayer: SENDER_ADDRESS,
			});
			await insertTransferAttempt({
				customerId: customerB.id,
				amount: 775,
				assetAmount: 7_754_217n,
				assetOffset: 4_217n,
				createdAt: new Date("2026-11-26T09:51:00.000Z"),
				hintReference: txHash,
				payerIdentifier: SENDER_ADDRESS,
				claimedPayer: "0x4444444444444444444444444444444444444444",
			});
			await insertTransferAttempt({
				customerId: customerLate.id,
				amount: 775,
				assetAmount: 7_754_221n,
				assetOffset: 4_221n,
				status: "FAILED",
				createdAt: new Date("2026-11-23T09:51:00.000Z"),
				expiresAt: new Date("2026-11-23T10:51:00.000Z"),
			});

			const getRes = await runWithClock(fixedClock(occurredAt), () =>
				apiRequest("GET", `/payment_receipts/${receiptId}`),
			);
			expect(getRes.status).toBe(200);
			const parsedGet = paymentReceiptResponseSchema.parse(getRes.json);
			const hinting = parsedGet.hinting_attempts ?? [];
			expect(hinting).toHaveLength(2);
			expect(
				hinting.find((entry) => entry.attempt_id === firstAttempt.attempt.id)
					?.payer_matches_sender,
			).toBe("claimed");
			expect(
				hinting.find((entry) => entry.attempt_id !== firstAttempt.attempt.id)
					?.payer_matches_sender,
			).toBe("none");

			const suggested = parsedGet.suggested_matches;
			expect(suggested?.late.length).toBe(1);
			expect(suggested?.short.length ?? 0).toBeLessThanOrEqual(5);
			expect(suggested?.short.length ?? 0).toBeGreaterThanOrEqual(2);

			const refused = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "competing-refused",
					body: {
						actor: "ops@example.com",
						action: "apply_to_attempt",
						payment_attempt: firstAttempt.attempt.id,
						note: "Trying without competing hints flag",
					},
				},
			);
			expect(refused.status).toBe(409);
			expect(errorBodySchema.parse(refused.json).error.code).toBe(
				"PAYMENT_RECEIPT_COMPETING_HINTS",
			);

			const confirmed = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "competing-confirmed",
					body: {
						actor: "ops@example.com",
						action: "apply_to_attempt",
						payment_attempt: firstAttempt.attempt.id,
						note: "Verified payer ownership via support",
						confirm_competing_hints: true,
					},
				},
			);
			expect(confirmed.status).toBe(202);
			const pending = operatorApprovalResponseSchema.parse(confirmed.json);
			expect(pending).toMatchObject({
				action: "payment_receipt.resolve",
				status: "pending",
				reasons: ["confirm_competing_hints", "buyer_claim"],
				requested_by: "ops@example.com",
			});
			const untouched = await apiRequest(
				"GET",
				`/payment_receipts/${receiptId}`,
			);
			expect(paymentReceiptResponseSchema.parse(untouched.json).status).toBe(
				"unmatched",
			);

			const selfApproval = await apiRequest(
				"POST",
				`/operator_approvals/${pending.id}/approve`,
				{ body: { actor: "ops@example.com" } },
			);
			expect(selfApproval.status).toBe(409);

			const approved = await apiRequest(
				"POST",
				`/operator_approvals/${pending.id}/approve`,
				{ body: { actor: "ops-second@example.com" } },
			);
			expect(approved.status).toBe(200);
			expect(operatorApprovalResponseSchema.parse(approved.json)).toMatchObject(
				{
					status: "approved",
					approval_kind: "second_actor",
					result: { object: "payment_receipt", id: receiptId },
				},
			);
			const applied = paymentReceiptResponseSchema.parse(
				(await apiRequest("GET", `/payment_receipts/${receiptId}`)).json,
			);
			expect(applied.status).toBe("held");
			expect(applied.resolution?.actor).toBe("ops@example.com");
			expect(applied.resolution?.confirm_competing_hints).toBe(true);
		});

		test("GET lists an attempt whose buyer reported the receipt's transaction in other case with a log suffix, and skips attempts that reported another transaction", async () => {
			const customer = await createCustomer("hint-key");
			const occurredAt = new Date("2026-11-26T10:00:00.000Z");
			const txHash = "0xhintkeymatch0000000000000000000000000001";
			const receipt = await insertReceipt({
				transId: txHash,
				amount: 770,
				assetAmount: "7700000",
				occurredAt,
			});
			const suffixed = await insertTransferAttempt({
				customerId: customer.id,
				amount: 775,
				assetAmount: 7_754_301n,
				assetOffset: 4_301n,
				hintReference: `  ${txHash.toUpperCase().replace("0X", "0x")}:log-3 `,
			});
			await insertTransferAttempt({
				customerId: customer.id,
				amount: 775,
				assetAmount: 7_754_302n,
				assetOffset: 4_302n,
				hintReference: "0xhintkeyother000000000000000000000000000001",
			});

			const parsed = paymentReceiptResponseSchema.parse(
				(
					await runWithClock(fixedClock(occurredAt), () =>
						apiRequest(
							"GET",
							`/payment_receipts/${addPrefix("payment_receipts", receipt.id)}`,
						),
					)
				).json,
			);
			expect(
				(parsed.hinting_attempts ?? []).map((entry) => entry.attempt_id),
			).toEqual([suffixed.attempt.id]);
		});

		test("GET suggests a failed attempt created 10 days before the receipt whose window closed 2 days before it, and drops one whose window closed 8 days before", async () => {
			const customer = await createCustomer("late-window");
			const occurredAt = new Date("2027-03-10T10:00:00.000Z");
			const day = 86_400_000;
			const receipt = await insertReceipt({
				transId: "0xlatewindow000000000000000000000000000001",
				amount: 770,
				assetAmount: "7700000",
				occurredAt,
			});
			const inWindow = await insertTransferAttempt({
				customerId: customer.id,
				amount: 775,
				assetAmount: 7_754_401n,
				assetOffset: 4_401n,
				status: "FAILED",
				createdAt: new Date(occurredAt.getTime() - 10 * day),
				expiresAt: new Date(occurredAt.getTime() - 2 * day),
			});
			await insertTransferAttempt({
				customerId: customer.id,
				amount: 775,
				assetAmount: 7_754_402n,
				assetOffset: 4_402n,
				status: "FAILED",
				createdAt: new Date(occurredAt.getTime() - 9 * day),
				expiresAt: new Date(occurredAt.getTime() - 8 * day),
			});

			const parsed = paymentReceiptResponseSchema.parse(
				(
					await runWithClock(fixedClock(occurredAt), () =>
						apiRequest(
							"GET",
							`/payment_receipts/${addPrefix("payment_receipts", receipt.id)}`,
						),
					)
				).json,
			);
			expect(
				(parsed.suggested_matches?.late ?? []).map((entry) => entry.attempt_id),
			).toEqual([inWindow.attempt.id]);
		});

		test("applying a USD 7.70 receipt to an attempt whose buyer claimed it answers 202 with buyer_claim, moves nothing, refuses the requester even after 24 hours, and a second operator's approval applies it", async () => {
			const customer = await createCustomer("buyer-claim");
			const occurredAt = new Date("2026-11-26T10:00:00.000Z");
			const txHash = "0xstrangerclaim0000000000000000000000000001";
			const receipt = await insertReceipt({
				transId: txHash,
				amount: 770,
				assetAmount: "7700000",
				occurredAt,
			});
			const receiptId = addPrefix("payment_receipts", receipt.id);
			const { attempt } = await insertTransferAttempt({
				customerId: customer.id,
				amount: 770,
				assetAmount: 7_704_213n,
				assetOffset: 4_213n,
				createdAt: new Date("2026-11-26T09:50:00.000Z"),
				hintReference: txHash,
				claimedPayer: SENDER_ADDRESS,
			});
			const attemptRow = () =>
				getAdapterOperations(kit.adapter).findOne("payment_attempts", [
					{ field: "id", value: stripPrefix(attempt.id) },
				]);
			const allocations = () =>
				getAdapterOperations(kit.adapter).findAll(
					"payment_receipt_allocations",
					[{ field: "receipt_id", value: receipt.id }],
				);

			const held = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "buyer-claim-resolve",
					body: {
						actor: "ops-wanjiku",
						action: "apply_to_attempt",
						payment_attempt: attempt.id,
						note: "Buyer says this transfer is theirs",
					},
				},
			);
			expect(held.status).toBe(202);
			const pending = operatorApprovalResponseSchema.parse(held.json);
			expect(pending).toMatchObject({
				action: "payment_receipt.resolve",
				object_id: receiptId,
				status: "pending",
				reasons: ["buyer_claim"],
				requested_by: "ops-wanjiku",
				amount: 770,
				currency: "USD",
			});

			const untouched = paymentReceiptResponseSchema.parse(
				(await apiRequest("GET", `/payment_receipts/${receiptId}`)).json,
			);
			expect(untouched.status).toBe("unmatched");
			expect(untouched.resolution ?? null).toBeNull();
			expect(await allocations()).toHaveLength(0);
			expect(
				BigInt(String((await attemptRow())?.asset_amount_received ?? "0")),
			).toBe(0n);

			const selfApproval = await apiRequest(
				"POST",
				`/operator_approvals/${pending.id}/approve`,
				{ body: { actor: "ops-wanjiku" } },
			);
			expect(selfApproval.status).toBe(409);
			expect(errorBodySchema.parse(selfApproval.json).error.code).toBe(
				"OPERATOR_APPROVAL_SECOND_ACTOR_REQUIRED",
			);

			await kit.pool.query(
				"update operator_approvals set requested_at = requested_at - interval '25 hours', self_approve_after = self_approve_after - interval '25 hours' where id = $1",
				[stripPrefix(pending.id)],
			);
			const lateSelfApproval = await apiRequest(
				"POST",
				`/operator_approvals/${pending.id}/approve`,
				{ body: { actor: "ops-wanjiku" } },
			);
			expect(lateSelfApproval.status).toBe(409);
			expect(errorBodySchema.parse(lateSelfApproval.json).error.code).toBe(
				"OPERATOR_APPROVAL_SECOND_ACTOR_REQUIRED",
			);
			expect(await allocations()).toHaveLength(0);

			const approved = await apiRequest(
				"POST",
				`/operator_approvals/${pending.id}/approve`,
				{ body: { actor: "ops-otieno" } },
			);
			expect(approved.status).toBe(200);
			expect(operatorApprovalResponseSchema.parse(approved.json)).toMatchObject(
				{
					status: "approved",
					approval_kind: "second_actor",
					decided_by: "ops-otieno",
					result: { object: "payment_receipt", id: receiptId },
				},
			);
			const applied = paymentReceiptResponseSchema.parse(
				(await apiRequest("GET", `/payment_receipts/${receiptId}`)).json,
			);
			expect(applied.resolution?.payment_attempt_id).toBe(attempt.id);
			expect(applied.resolution?.actor).toBe("ops-wanjiku");
			expect(
				BigInt(String((await attemptRow())?.asset_amount_received ?? "0")),
			).toBe(7_700_000n);
		});

		test("a receipt an attempt hints at is held with buyer_claim for apply_to_attempt, credit_customer and apply_to_invoice, and ignore is not held", async () => {
			const claimant = await createCustomer("hint-claimant");
			const other = await createCustomer("hint-other");
			const txHash = "0xhintedreceipt000000000000000000000000000001";
			const receipt = await insertReceipt({
				transId: txHash,
				amount: 770,
				assetAmount: "7700000",
			});
			const receiptId = addPrefix("payment_receipts", receipt.id);
			await insertTransferAttempt({
				customerId: claimant.id,
				amount: 770,
				assetAmount: 7_704_213n,
				assetOffset: 4_213n,
				hintReference: txHash,
			});
			const { attempt: unclaimed } = await insertTransferAttempt({
				customerId: other.id,
				amount: 770,
				assetAmount: 7_704_217n,
				assetOffset: 4_217n,
			});
			const resolveWith = (idempotencyKey: string, body: Metadata) =>
				apiRequest("POST", `/payment_receipts/${receiptId}/resolve`, {
					idempotencyKey,
					body: { actor: "ops-wanjiku", note: "Buyer ticket", ...body },
				});

			const held = await Promise.all([
				resolveWith("hinted-apply", {
					action: "apply_to_attempt",
					payment_attempt: unclaimed.id,
				}),
				resolveWith("hinted-credit", {
					action: "credit_customer",
					customer: other.id,
				}),
				resolveWith("hinted-invoice", {
					action: "credit_customer",
					customer: other.id,
					apply_to_invoice: addPrefix(
						"invoices",
						"0199a0a0-0000-7000-8000-000000000042",
					),
				}),
			]);
			for (const response of held) {
				expect(response.status).toBe(202);
				expect(
					operatorApprovalResponseSchema.parse(response.json).reasons,
				).toEqual(["buyer_claim"]);
			}
			const untouched = paymentReceiptResponseSchema.parse(
				(await apiRequest("GET", `/payment_receipts/${receiptId}`)).json,
			);
			expect(untouched.status).toBe("unmatched");

			const ignored = await resolveWith("hinted-ignore", { action: "ignore" });
			expect(ignored.status).toBe(200);
			expect(paymentReceiptResponseSchema.parse(ignored.json).status).toBe(
				"ignored",
			);
		});

		test("a buyer's report made after the request still refuses the requester's approval after 24 hours", async () => {
			const customer = await createCustomer("late-claim");
			const usdc = findEvmNetworkById("base")?.assets[0];
			if (usdc === undefined) throw new Error("the registry has no Base USDC");
			const txHash = "0xlateclaim00000000000000000000000000000001";
			const receipt = await insertReceipt({
				transId: txHash,
				amount: 100_000,
				assetId: usdc.id,
				assetAmount: "1000000000",
			});
			const receiptId = addPrefix("payment_receipts", receipt.id);
			const { attempt } = await insertTransferAttempt({
				customerId: customer.id,
				amount: 100_000,
				assetAmount: 1_000_004_213n,
				assetOffset: 4_213n,
				assetId: usdc.id,
			});

			const held = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "late-claim-resolve",
					body: {
						actor: "ops-wanjiku",
						action: "apply_to_attempt",
						payment_attempt: attempt.id,
						note: "Large transfer matched before any buyer report",
					},
				},
			);
			expect(held.status).toBe(202);
			const pending = operatorApprovalResponseSchema.parse(held.json);
			expect(pending.reasons).toEqual(["high_value"]);

			await kit.pool.query(
				"update payment_attempts set hint_reference = $1, hint_key = $3 where id = $2",
				[txHash, stripPrefix(attempt.id), txHash.toLowerCase()],
			);
			await kit.pool.query(
				"update operator_approvals set requested_at = requested_at - interval '25 hours', self_approve_after = self_approve_after - interval '25 hours' where id = $1",
				[stripPrefix(pending.id)],
			);
			const selfApproval = await apiRequest(
				"POST",
				`/operator_approvals/${pending.id}/approve`,
				{ body: { actor: "ops-wanjiku" } },
			);
			expect(selfApproval.status).toBe(409);
			expect(errorBodySchema.parse(selfApproval.json).error.code).toBe(
				"OPERATOR_APPROVAL_SECOND_ACTOR_REQUIRED",
			);
			const untouched = paymentReceiptResponseSchema.parse(
				(await apiRequest("GET", `/payment_receipts/${receiptId}`)).json,
			);
			expect(untouched.status).toBe("unmatched");
		});

		test("a USD 1,000 resolution answers 202, moves nothing, and a second operator's approval applies it", async () => {
			const customer = await createCustomer("high-value");
			const usdc = findEvmNetworkById("base")?.assets[0];
			if (usdc === undefined) throw new Error("the registry has no Base USDC");
			const receipt = await insertReceipt({
				amount: 100_000,
				assetId: usdc.id,
				assetAmount: "1000000000",
			});
			const receiptId = addPrefix("payment_receipts", receipt.id);
			const body: Metadata = {
				actor: "ops-wanjiku",
				action: "credit_customer",
				customer: customer.id,
				note: "Large transfer matched to the customer's support ticket",
			};
			const balance = () =>
				readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				);
			const allocations = () =>
				getAdapterOperations(kit.adapter).findAll(
					"payment_receipt_allocations",
					[{ field: "receipt_id", value: receipt.id }],
				);

			const held = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{ idempotencyKey: "high-value-resolve", body },
			);
			expect(held.status).toBe(202);
			const pending = operatorApprovalResponseSchema.parse(held.json);
			expect(pending).toMatchObject({
				action: "payment_receipt.resolve",
				object_type: "payment_receipt",
				object_id: receiptId,
				status: "pending",
				reasons: ["high_value"],
				requested_by: "ops-wanjiku",
				amount: 100_000,
				currency: "USD",
			});

			const replay = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{ idempotencyKey: "high-value-resolve", body },
			);
			expect(replay.status).toBe(202);
			expect(replay.json).toEqual(held.json);

			const untouched = paymentReceiptResponseSchema.parse(
				(await apiRequest("GET", `/payment_receipts/${receiptId}`)).json,
			);
			expect(untouched.status).toBe("unmatched");
			expect(untouched.resolution ?? null).toBeNull();
			expect(await balance()).toBe(0);
			expect(await allocations()).toHaveLength(0);

			const selfApproval = await apiRequest(
				"POST",
				`/operator_approvals/${pending.id}/approve`,
				{ body: { actor: "ops-wanjiku" } },
			);
			expect(selfApproval.status).toBe(409);
			expect(errorBodySchema.parse(selfApproval.json).error.code).toBe(
				"OPERATOR_APPROVAL_SELF_TOO_EARLY",
			);
			expect(await balance()).toBe(0);

			const approved = await apiRequest(
				"POST",
				`/operator_approvals/${pending.id}/approve`,
				{ body: { actor: "ops-otieno" } },
			);
			expect(approved.status).toBe(200);
			expect(operatorApprovalResponseSchema.parse(approved.json)).toMatchObject(
				{
					status: "approved",
					approval_kind: "second_actor",
					decided_by: "ops-otieno",
					result: { object: "payment_receipt", id: receiptId },
				},
			);
			expect(await balance()).toBe(100_000);
			expect(await allocations()).toHaveLength(1);
			const resolved = paymentReceiptResponseSchema.parse(
				(await apiRequest("GET", `/payment_receipts/${receiptId}`)).json,
			);
			expect(resolved.resolution?.actor).toBe("ops-wanjiku");
			expect(resolved.resolution?.customer_id).toBe(customer.id);
		});

		test("credit_customer and reassign_credit store the receipt's network, asset and base amount on the attempts they create", async () => {
			const usdc = findEvmNetworkById("base")?.assets[0];
			if (usdc === undefined) throw new Error("the registry has no Base USDC");
			const customerA = await createCustomer("paid-asset-from");
			const customerB = await createCustomer("paid-asset-to");
			const receipt = await insertReceipt({
				amount: 2_500,
				assetId: usdc.id,
				assetAmount: "25000000",
			});
			const receiptId = addPrefix("payment_receipts", receipt.id);

			const credited = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "paid-asset-credit",
					body: {
						actor: "ops@example.com",
						action: "credit_customer",
						customer: customerA.id,
						note: "Matched to customer A",
					},
				},
			);
			expect(credited.status).toBe(200);
			const reassigned = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/reassign_credit`,
				{
					idempotencyKey: "paid-asset-reassign",
					body: {
						actor: "ops@example.com",
						customer: customerB.id,
						note: "Customer A confirmed the transfer belonged to customer B",
					},
				},
			);
			expect(reassigned.status).toBe(200);

			const { rows } = await kit.pool.query(
				"select network, asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount from payment_attempts where receipt_id = $1",
				[receipt.id],
			);
			const paidAsset = {
				network: "base",
				asset_id: usdc.id,
				asset_symbol: usdc.symbol,
				asset_decimals: usdc.decimals,
				asset_unit: usdc.unit,
				asset_amount: "25000000",
			};
			expect(rows).toEqual([paidAsset, paidAsset]);
		});

		test.each([false, true])(
			"queues both receipt rechecks once when an operator settles a split transfer (buyer claim %s)",
			async (buyerClaim) => {
				const customer = await createCustomer("split-rechecks");
				const at = new Date();
				const first = await insertReceipt({ amount: 400, occurredAt: at });
				const second = await insertReceipt({ amount: 600, occurredAt: at });
				const { attempt } = await insertTransferAttempt({
					customerId: customer.id,
					amount: 1000,
					assetAmount: 10_000_000n,
					assetOffset: 0n,
					createdAt: new Date(at.getTime() - 60_000),
					expiresAt: new Date(at.getTime() + 600_000),
					hintReference: buyerClaim ? second.provider_transaction_id : null,
					claimedPayer: buyerClaim ? SENDER_ADDRESS : null,
				});
				const apply = (id: string) =>
					apiRequest(
						"POST",
						`/payment_receipts/${addPrefix("payment_receipts", id)}/resolve`,
						{
							idempotencyKey: `split-${id}`,
							body: {
								actor: "ops-otieno",
								action: "apply_to_attempt",
								payment_attempt: attempt.id,
								note: "Apply the verified transfer",
							},
						},
					);
				const settle = async (id: string) => {
					const result = await apply(id);
					expect(result.status, JSON.stringify(result.json)).toBe(
						buyerClaim ? 202 : 200,
					);
					if (!buyerClaim) return;
					const pending = operatorApprovalResponseSchema.parse(result.json);
					expect(rechecks.size).toBe(0);
					const approved = await apiRequest(
						"POST",
						`/operator_approvals/${pending.id}/approve`,
						{ body: { actor: "ops-wanjiku" } },
					);
					expect(approved.status, JSON.stringify(approved.json)).toBe(200);
				};
				await settle(first.id);
				expect(
					(await kit.internalAdapter.findPaymentReceiptById(first.id))?.status,
				).toBe("HELD");
				expect(rechecks.size).toBe(0);
				await settle(second.id);
				expect(
					(await kit.internalAdapter.findPaymentAttempt(attempt.id))?.status,
				).toBe("SUCCEEDED");
				expect([...rechecks.values()].sort()).toEqual(
					[first.id, second.id].sort(),
				);
				await apply(second.id);
				expect(rechecks.size).toBe(2);
			},
		);

		test("applying a USD 7.70 transfer to a live USD 7.754213 attempt makes the receipt HELD and reserves the remainder", async () => {
			const customer = await createCustomer("short-transfer");
			const occurredAt = new Date("2026-11-26T10:00:00.000Z");
			const { attempt } = await insertTransferAttempt({
				customerId: customer.id,
				amount: 775,
				assetAmount: 7_754_213n,
				assetOffset: 4_213n,
				createdAt: new Date("2026-11-26T09:45:00.000Z"),
				expiresAt: new Date("2026-11-26T11:45:00.000Z"),
			});
			const receipt = await insertReceipt({
				amount: 770,
				assetAmount: "7700000",
				occurredAt,
			});
			const receiptId = addPrefix("payment_receipts", receipt.id);

			const resolved = await runWithClock(fixedClock(occurredAt), () =>
				apiRequest("POST", `/payment_receipts/${receiptId}/resolve`, {
					idempotencyKey: "short-transfer-apply",
					body: {
						actor: "ops@example.com",
						action: "apply_to_attempt",
						payment_attempt: attempt.id,
						note: "Exchange deducted 0.05 USD fee on transfer",
					},
				}),
			);

			expect(resolved.status).toBe(200);
			const parsedResolved = paymentReceiptResponseSchema.parse(resolved.json);
			expect(parsedResolved.status).toBe("held");
			expect(parsedResolved.lifecycle_status).toBe("HELD");
			const remainder = parsedResolved.remainder ?? null;
			expect(remainder).not.toBeNull();
			expect(remainder?.attempt_id).toBe(attempt.id);
			const remainderUnits = BigInt(remainder!.amount);
			const remainderOffset = BigInt(remainder!.offset);
			expect(remainderUnits - remainderOffset).toBe(50_000n);
			expect(remainderOffset).toBeGreaterThan(0n);

			const updatedAttempt = await getAdapterOperations(kit.adapter).findOne(
				"payment_attempts",
				[{ field: "id", value: stripPrefix(attempt.id) }],
			);
			expect(updatedAttempt?.status).toBe("PENDING");
			expect(BigInt(String(updatedAttempt?.asset_amount_received ?? "0"))).toBe(
				7_700_000n,
			);
			expect(
				nextActionAmountSchema.parse(updatedAttempt?.next_action).amount,
			).toBe(remainder!.amount);

			const keys = await kit.internalAdapter
				.listPaymentAttemptMatchKeysForAttempt!(stripPrefix(attempt.id));
			const activeRemainderKey = keys.find(
				(key) => key.active && key.match_key === remainder!.match_key,
			);
			expect(activeRemainderKey).toBeDefined();
		});

		test("missing note returns 400, missing Idempotency-Key returns 400, and safety flags are enforced", async () => {
			const customer = await createCustomer("validation");
			const occurredAt = new Date("2026-11-26T10:00:00.000Z");
			const receipt = await insertReceipt({
				amount: 1_000,
				occurredAt,
				raw: { screening: { status: "blocked", reason: "sanctions_match" } },
			});
			const receiptId = addPrefix("payment_receipts", receipt.id);

			const missingNote = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "val-missing-note",
					body: {
						actor: "ops@example.com",
						action: "ignore",
					},
				},
			);
			expect(missingNote.status).toBe(400);

			const blankNote = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "val-blank-note",
					body: {
						actor: "ops@example.com",
						action: "ignore",
						note: "   ",
					},
				},
			);
			expect(blankNote.status).toBe(400);

			const badActor = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "val-bad-actor",
					body: {
						actor: "studio:local",
						action: "ignore",
						note: "Valid note",
					},
				},
			);
			expect(badActor.status).toBe(400);

			const missingIdem = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					body: {
						actor: "ops@example.com",
						action: "ignore",
						note: "Valid note",
					},
				},
			);
			expect(missingIdem.status).toBe(400);
			expect(errorBodySchema.parse(missingIdem.json).error.code).toBe(
				"IDEMPOTENCY_KEY_REQUIRED",
			);

			const screeningBlocked = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "val-screening-blocked",
					body: {
						actor: "ops@example.com",
						action: "credit_customer",
						customer: customer.id,
						note: "Attempting credit on blocked receipt",
					},
				},
			);
			expect(screeningBlocked.status).toBe(409);
			expect(errorBodySchema.parse(screeningBlocked.json).error.code).toBe(
				"PAYMENT_RECEIPT_SCREENING_BLOCKED",
			);

			const laterAttempt = await insertTransferAttempt({
				customerId: customer.id,
				amount: 1_000,
				assetAmount: 10_004_213n,
				assetOffset: 4_213n,
				createdAt: new Date("2026-11-26T10:30:00.000Z"),
			});
			const predatesHeld = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "val-predates",
					body: {
						actor: "ops@example.com",
						action: "apply_to_attempt",
						payment_attempt: laterAttempt.attempt.id,
						note: "Override screening but not predating transfer",
						override_screening: true,
					},
				},
			);
			expect(predatesHeld.status).toBe(202);
			const predatesApproval = operatorApprovalResponseSchema.parse(
				predatesHeld.json,
			);
			expect(predatesApproval.reasons).toEqual(["override_screening"]);
			const predatesRefused = await apiRequest(
				"POST",
				`/operator_approvals/${predatesApproval.id}/approve`,
				{ body: { actor: "ops-second@example.com" } },
			);
			expect(predatesRefused.status).toBe(409);
			expect(errorBodySchema.parse(predatesRefused.json).error.code).toBe(
				"PAYMENT_RECEIPT_PREDATES_ATTEMPT",
			);

			const ignored = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "val-ignore-ok",
					body: {
						actor: "ops@example.com",
						action: "ignore",
						note: "Confirmed spam dust transfer",
					},
				},
			);
			expect(ignored.status).toBe(200);
			const parsedIgnored = paymentReceiptResponseSchema.parse(ignored.json);
			expect(parsedIgnored.status).toBe("ignored");
			expect(parsedIgnored.lifecycle_status).toBe("IGNORED");
		});

		test("after reassign_credit, reconciliation reports no difference for the receipt and senly doctor passes", async () => {
			const nowAt = new Date();
			const dayStart = new Date(
				Date.UTC(
					nowAt.getUTCFullYear(),
					nowAt.getUTCMonth(),
					nowAt.getUTCDate(),
					0,
					0,
					0,
				),
			);
			const dayEnd = new Date(dayStart.getTime() + 86_400_000);
			const occurredAt = new Date(dayStart.getTime() + 60_000);
			const customerA = await createCustomer("reassign-from");
			const customerB = await createCustomer("reassign-to");
			const receipt = await insertReceipt({
				amount: 4_200,
				currency: Currency.KES,
				provider: "DARAJA",
				network: "mpesa",
				assetId: "KES",
				assetAmount: "4200",
				account: "174379",
				payerType: "phone",
				payerIdentifier: "254708374149",
				occurredAt,
			});
			const receiptId = addPrefix("payment_receipts", receipt.id);

			const credited = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/resolve`,
				{
					idempotencyKey: "reassign-step-credit",
					body: {
						actor: "ops@example.com",
						action: "credit_customer",
						customer: customerA.id,
						note: "Initial credit to customer A",
					},
				},
			);
			expect(credited.status).toBe(200);

			const reassigned = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/reassign_credit`,
				{
					idempotencyKey: "reassign-step-move",
					body: {
						actor: "ops@example.com",
						customer: customerB.id,
						note: "Customer A confirmed payment belonged to Customer B",
					},
				},
			);
			expect(reassigned.status).toBe(200);
			expect(
				paymentReceiptResponseSchema.parse(reassigned.json)
					.correction_refund_id,
			).toBeTruthy();

			const replay = await apiRequest(
				"POST",
				`/payment_receipts/${receiptId}/reassign_credit`,
				{
					idempotencyKey: "reassign-step-move",
					body: {
						actor: "ops@example.com",
						customer: customerB.id,
						note: "Customer A confirmed payment belonged to Customer B",
					},
				},
			);
			expect(replay.status).toBe(200);
			expect(replay.json).toEqual(reassigned.json);

			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customerA.id,
					Currency.KES,
				),
			).toBe(0);
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customerB.id,
					Currency.KES,
				),
			).toBe(4_200);

			const inflows = await reconcileInflows(kit.adapter, {
				from: dayStart,
				to: dayEnd,
			});
			const kesBucket = inflows.find(
				(entry) => entry.currency === Currency.KES,
			);
			expect(kesBucket).toBeDefined();
			expect(kesBucket?.difference).toBe(0);
			expect(kesBucket?.settled).toBe(4_200);
			expect(kesBucket?.clearingDebits).toBe(4_200);

			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);

			const doctorReceipts = await runDoctorReceiptsCheck(kit, dayEnd);
			expect(doctorReceipts.status).toBe("pass");
		});

		const baseTransferFixture = () => {
			const transfers: StablecoinTwinTransfer[] = [];
			const twin = createEvmTwin({ initialHeight: 100n, transfers });
			const receivingAccount = twin
				.describe()
				.networks.find((candidate) => candidate.id === "base")!.accounts[0]!;
			const twinContext = partialFake<PaymentContext>({
				options: {
					version: DEFAULT_VERSION,
					rateLimit: { enabled: false },
				},
				version: DEFAULT_VERSION,
				appName: "receipt-reorg-test",
				secret: "receipt-reorg-test-secret-0123456789abcdef",
				baseURL: BASE_URL,
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: createTestPaymentRegistry().register(twin),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: silentLogger,
			});
			const workerDeps = {
				context: twinContext,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				apiVersion: DEFAULT_VERSION,
			};
			const observe = (at: Date) =>
				runWithClock(fixedClock(at), () =>
					handleObserve(
						{ provider: EVM_PROVIDER_ID, stream: "base", network: "base" },
						workerDeps,
					),
				);
			return { transfers, receivingAccount, workerDeps, observe };
		};

		test("relocated transfer after reorg and 24h recheck cannot double-credit until the missing settlement is reversed", async () => {
			const customer = await createCustomer("reorg-after-recheck");
			const baseNetwork = findEvmNetworkById("base");
			const usdc = baseNetwork?.assets[0];
			if (!baseNetwork || !usdc) {
				throw new Error("the registry has no Base USDC");
			}
			const txHash = `0x${"b".repeat(64)}`;
			const initialTime = new Date("2026-11-26T10:00:00.000Z");
			const reorgTime = new Date("2026-11-26T10:05:00.000Z");
			const recheckTime = new Date("2026-11-27T10:05:00.000Z");
			const { transfers, receivingAccount, workerDeps, observe } =
				baseTransferFixture();

			await observe(initialTime);

			transfers.push({
				network: "base",
				assetId: usdc.id,
				txId: txHash,
				eventIndex: 17,
				from: SENDER_ADDRESS,
				to: receivingAccount,
				amount: 17_510_000n,
				blockRef: 102n,
				blockTime: initialTime,
				status: "final",
			});

			await observe(initialTime);

			const receipt17 =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					EVM_PROVIDER_ID,
					"base",
					`${txHash}:17`,
				);
			expect(receipt17?.status).toBe("UNMATCHED");
			const receipt17Id = addPrefix("payment_receipts", receipt17!.id);

			const firstCredit = await runWithClock(fixedClock(initialTime), () =>
				apiRequest("POST", `/payment_receipts/${receipt17Id}/resolve`, {
					idempotencyKey: "reorg-credit-17",
					body: {
						actor: "ops@example.com",
						action: "credit_customer",
						customer: customer.id,
						note: "Credit observed Base USDC transfer",
					},
				}),
			);
			expect(firstCredit.status).toBe(200);
			const parsedFirst = paymentReceiptResponseSchema.parse(firstCredit.json);
			expect(parsedFirst.payment_intent_id).toBeTruthy();
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(1_751);

			transfers.splice(0, transfers.length, {
				network: "base",
				assetId: usdc.id,
				txId: txHash,
				eventIndex: 18,
				from: SENDER_ADDRESS,
				to: receivingAccount,
				amount: 17_510_000n,
				blockRef: 106n,
				blockTime: reorgTime,
				status: "final",
			});

			const recheck = await runWithClock(fixedClock(recheckTime), () =>
				handleReceiptRecheck(
					{ receipt_id: receipt17!.id, network: "base" },
					workerDeps,
				),
			);
			expect(recheck).toEqual({
				status: "flagged_missing",
				receiptId: receipt17!.id,
				reviewReason: "settled_transfer_missing",
			});

			await observe(recheckTime);

			const receipt18 =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					EVM_PROVIDER_ID,
					"base",
					`${txHash}:18`,
				);
			expect(receipt18?.status).toBe("NEEDS_REVIEW");
			expect(receipt18?.review_reason).toBe(RELOCATED_TRANSFER_REVIEW_REASON);
			const receipt18Id = addPrefix("payment_receipts", receipt18!.id);

			const blockedCredit = await runWithClock(fixedClock(recheckTime), () =>
				apiRequest("POST", `/payment_receipts/${receipt18Id}/resolve`, {
					idempotencyKey: "reorg-credit-18-blocked",
					body: {
						actor: "ops@example.com",
						action: "credit_customer",
						customer: customer.id,
						note: "Attempt second credit while :17 is still credited",
					},
				}),
			);
			expect(blockedCredit.status).toBe(409);
			expect(errorBodySchema.parse(blockedCredit.json).error.code).toBe(
				RELOCATED_TRANSFER_CONFLICT_CODE,
			);
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(1_751);

			await runWithClock(fixedClock(recheckTime), () =>
				recordExternalReversal(
					kit.internalAdapter,
					kit.adapter,
					{
						paymentIntentId: parsedFirst.payment_intent_id!,
						providerReference: `${txHash}:17:missing`,
						reason: "TRANSFER_MISSING",
					},
					{
						apiVersion: DEFAULT_VERSION,
						requestId: "reorg-reversal-17",
						paymentRegistry: workerDeps.context.paymentRegistry,
					},
				),
			);
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(0);

			const allowedCredit = await runWithClock(fixedClock(recheckTime), () =>
				apiRequest("POST", `/payment_receipts/${receipt18Id}/resolve`, {
					idempotencyKey: "reorg-credit-18-after-reversal",
					body: {
						actor: "ops@example.com",
						action: "credit_customer",
						customer: customer.id,
						note: "Credit relocated canonical transfer after reversing :17",
					},
				}),
			);
			expect(allowedCredit.status).toBe(200);
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(1_751);
			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("relocated transfer observed before 24h recheck does not auto-settle a live attempt, refuses apply or credit, and allows ignore", async () => {
			const customer = await createCustomer("reorg-before-recheck");
			const usdc = findEvmNetworkById("base")?.assets[0];
			if (!usdc) throw new Error("the registry has no Base USDC");
			const txHash = `0x${"d".repeat(64)}`;
			const initialTime = new Date("2026-11-26T10:00:00.000Z");
			const reorgTime = new Date("2026-11-26T10:02:00.000Z");
			const { transfers, receivingAccount, observe } = baseTransferFixture();

			await observe(initialTime);

			transfers.push({
				network: "base",
				assetId: usdc.id,
				txId: txHash,
				eventIndex: 17,
				from: SENDER_ADDRESS,
				to: receivingAccount,
				amount: 17_510_000n,
				blockRef: 102n,
				blockTime: initialTime,
				status: "final",
			});
			await observe(initialTime);
			const receipt17 =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					EVM_PROVIDER_ID,
					"base",
					`${txHash}:17`,
				);
			const receipt17Id = addPrefix("payment_receipts", receipt17!.id);
			const credited = await runWithClock(fixedClock(initialTime), () =>
				apiRequest("POST", `/payment_receipts/${receipt17Id}/resolve`, {
					idempotencyKey: "pre-recheck-credit-17",
					body: {
						actor: "ops@example.com",
						action: "credit_customer",
						customer: customer.id,
						note: "Initial credit before reorg",
					},
				}),
			);
			expect(credited.status).toBe(200);

			const openIntent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_751,
				currency: Currency.USD,
				customer_id: customer.id,
				provider: EVM_PROVIDER_ID,
			});
			const openAttempt = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: openIntent.id,
				provider: EVM_PROVIDER_ID,
				network: "base",
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				amount: 1_751,
				currency: Currency.USD,
				asset_id: usdc.id,
				asset_symbol: usdc.symbol,
				asset_decimals: usdc.decimals,
				asset_unit: Currency.USD,
				asset_amount: 17_510_000n,
				asset_offset: 0n,
				asset_amount_received: 0n,
				account: receivingAccount,
				payer_identifier: null,
				hint_reference: null,
				next_action: null,
				expires_at: new Date(reorgTime.getTime() + 60 * 60_000),
				raw: {},
			});
			await kit.pool.query(
				"update payment_attempts set created_at = $1, updated_at = $1 where id = $2",
				[initialTime, stripPrefix(openAttempt.id)],
			);
			const group = await kit.internalAdapter.lockPaymentReservationGroup!({
				provider: EVM_PROVIDER_ID,
				network: "base",
				account: receivingAccount,
				asset_id: usdc.id,
				step_amount: 17_510_000n,
			});
			await kit.internalAdapter.createPaymentAttemptMatchKey!({
				attempt_id: stripPrefix(openAttempt.id),
				provider: EVM_PROVIDER_ID,
				network: "base",
				match_key: amountMatchKey({
					recipient: receivingAccount,
					assetId: usdc.id,
					amount: 17_510_000n,
				}),
				group_id: group.id,
				offset: 0n,
			});

			transfers.splice(0, transfers.length, {
				network: "base",
				assetId: usdc.id,
				txId: txHash,
				eventIndex: 18,
				from: SENDER_ADDRESS,
				to: receivingAccount,
				amount: 17_510_000n,
				blockRef: 106n,
				blockTime: reorgTime,
				status: "final",
			});
			await observe(reorgTime);

			const receipt18 =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					EVM_PROVIDER_ID,
					"base",
					`${txHash}:18`,
				);
			expect(receipt18?.status).toBe("NEEDS_REVIEW");
			expect(receipt18?.review_reason).toBe(RELOCATED_TRANSFER_REVIEW_REASON);
			expect(
				(await kit.internalAdapter.findPaymentAttempt(openAttempt.id))?.status,
			).toBe("PENDING");
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(1_751);

			const receipt18Id = addPrefix("payment_receipts", receipt18!.id);
			const applyBlocked = await runWithClock(fixedClock(reorgTime), () =>
				apiRequest("POST", `/payment_receipts/${receipt18Id}/resolve`, {
					idempotencyKey: "pre-recheck-apply-18",
					body: {
						actor: "ops@example.com",
						action: "apply_to_attempt",
						payment_attempt: openAttempt.id,
						note: "Attempt manual apply while :17 is outstanding",
					},
				}),
			);
			expect(applyBlocked.status).toBe(409);
			expect(errorBodySchema.parse(applyBlocked.json).error.code).toBe(
				RELOCATED_TRANSFER_CONFLICT_CODE,
			);

			const ignored = await runWithClock(fixedClock(reorgTime), () =>
				apiRequest("POST", `/payment_receipts/${receipt18Id}/resolve`, {
					idempotencyKey: "pre-recheck-ignore-18",
					body: {
						actor: "ops@example.com",
						action: "ignore",
						note: "Original :17 settlement kept; dismiss relocated log",
					},
				}),
			);
			expect(ignored.status).toBe(200);
			expect(paymentReceiptResponseSchema.parse(ignored.json).status).toBe(
				"ignored",
			);
		});

		test("two legitimate equal transfer logs in the same transaction and block are both credited", async () => {
			const customer = await createCustomer("same-block-two-logs");
			const usdc = findEvmNetworkById("base")?.assets[0];
			if (!usdc) throw new Error("the registry has no Base USDC");
			const txHash = `0x${"c".repeat(64)}`;
			const at = new Date("2026-11-26T10:00:00.000Z");
			const { transfers, receivingAccount, observe } = baseTransferFixture();

			await observe(at);

			transfers.push(
				{
					network: "base",
					assetId: usdc.id,
					txId: txHash,
					eventIndex: 17,
					from: SENDER_ADDRESS,
					to: receivingAccount,
					amount: 17_510_000n,
					blockRef: 102n,
					blockTime: at,
					status: "final",
				},
				{
					network: "base",
					assetId: usdc.id,
					txId: txHash,
					eventIndex: 18,
					from: SENDER_ADDRESS,
					to: receivingAccount,
					amount: 17_510_000n,
					blockRef: 102n,
					blockTime: at,
					status: "final",
				},
			);

			await observe(at);

			const first =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					EVM_PROVIDER_ID,
					"base",
					`${txHash}:17`,
				);
			const second =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					EVM_PROVIDER_ID,
					"base",
					`${txHash}:18`,
				);
			expect(first?.status).toBe("UNMATCHED");
			expect(second?.status).toBe("UNMATCHED");

			const resFirst = await runWithClock(fixedClock(at), () =>
				apiRequest(
					"POST",
					`/payment_receipts/${addPrefix("payment_receipts", first!.id)}/resolve`,
					{
						idempotencyKey: "same-block-credit-17",
						body: {
							actor: "ops@example.com",
							action: "credit_customer",
							customer: customer.id,
							note: "First batch transfer log",
						},
					},
				),
			);
			const resSecond = await runWithClock(fixedClock(at), () =>
				apiRequest(
					"POST",
					`/payment_receipts/${addPrefix("payment_receipts", second!.id)}/resolve`,
					{
						idempotencyKey: "same-block-credit-18",
						body: {
							actor: "ops@example.com",
							action: "credit_customer",
							customer: customer.id,
							note: "Second batch transfer log",
						},
					},
				),
			);
			expect(resFirst.status).toBe(200);
			expect(resSecond.status).toBe(200);
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(3_502);
		});

		test("credits distinct logs with the same transaction hash across different networks, assets and senders", async () => {
			const customer = await createCustomer("distinct-dimensions");
			const txHash = `0x${"e".repeat(64)}`;
			const baseReceipt = await insertReceipt({
				transId: `${txHash}:17`,
				amount: 1_751,
				assetId: USD_ASSET_ID,
				assetAmount: "17510000",
				network: "base",
				payerIdentifier: SENDER_ADDRESS,
				raw: {
					transaction: txHash,
					origin: {
						source: 0,
						sources: 1,
						blockId: "0xblock102",
						eventIndex: 17,
					},
				},
			});
			const diffSender = await insertReceipt({
				transId: `${txHash}:18`,
				amount: 1_751,
				assetId: USD_ASSET_ID,
				assetAmount: "17510000",
				network: "base",
				payerIdentifier: "0x3333333333333333333333333333333333333333",
				raw: {
					transaction: txHash,
					origin: {
						source: 0,
						sources: 1,
						blockId: "0xblock106",
						eventIndex: 18,
					},
				},
			});
			const diffAsset = await insertReceipt({
				transId: `${txHash}:19`,
				amount: 1_751,
				assetId: "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2",
				assetAmount: "17510000",
				network: "base",
				payerIdentifier: SENDER_ADDRESS,
				raw: {
					transaction: txHash,
					origin: {
						source: 0,
						sources: 1,
						blockId: "0xblock106",
						eventIndex: 19,
					},
				},
			});
			const diffNetwork = await insertReceipt({
				transId: `${txHash}:20`,
				amount: 1_751,
				assetId: USD_ASSET_ID,
				assetAmount: "17510000",
				network: "arbitrum",
				payerIdentifier: SENDER_ADDRESS,
				raw: {
					transaction: txHash,
					origin: {
						source: 0,
						sources: 1,
						blockId: "0xblock106",
						eventIndex: 20,
					},
				},
			});

			for (const [idx, row] of [
				baseReceipt,
				diffSender,
				diffAsset,
				diffNetwork,
			].entries()) {
				const res = await apiRequest(
					"POST",
					`/payment_receipts/${addPrefix("payment_receipts", row.id)}/resolve`,
					{
						idempotencyKey: `distinct-dim-${idx}`,
						body: {
							actor: "ops@example.com",
							action: "credit_customer",
							customer: customer.id,
							note: `Distinct transfer ${idx}`,
						},
					},
				);
				expect(res.status, JSON.stringify({ idx, response: res.json })).toBe(
					200,
				);
			}
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(1_751 * 4);
		});

		test("verify of a DETECTED relocated receipt without origin persists blockId and blocks resolve and credit before recheck", async () => {
			const customer = await createCustomer("verify-before-recheck");
			const usdc = findEvmNetworkById("base")?.assets[0];
			if (!usdc) throw new Error("the registry has no Base USDC");
			const txHash = `0x${"f".repeat(64)}`;
			const initialTime = new Date("2026-11-26T10:00:00.000Z");
			const reorgTime = new Date("2026-11-26T10:04:00.000Z");
			const { transfers, receivingAccount, workerDeps, observe } =
				baseTransferFixture();

			await observe(initialTime);
			transfers.push({
				network: "base",
				assetId: usdc.id,
				txId: txHash,
				eventIndex: 17,
				from: SENDER_ADDRESS,
				to: receivingAccount,
				amount: 17_510_000n,
				blockRef: 102n,
				blockTime: initialTime,
				status: "final",
			});
			await observe(initialTime);

			const receipt17 =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					EVM_PROVIDER_ID,
					"base",
					`${txHash}:17`,
				);
			const credit17 = await runWithClock(fixedClock(initialTime), () =>
				apiRequest(
					"POST",
					`/payment_receipts/${addPrefix("payment_receipts", receipt17!.id)}/resolve`,
					{
						idempotencyKey: "verify-gap-credit-17",
						body: {
							actor: "ops@example.com",
							action: "credit_customer",
							customer: customer.id,
							note: "Initial credit at log 17 block 102",
						},
					},
				),
			);
			expect(credit17.status).toBe(200);

			transfers.splice(0, transfers.length, {
				network: "base",
				assetId: usdc.id,
				txId: txHash,
				eventIndex: 18,
				from: SENDER_ADDRESS,
				to: receivingAccount,
				amount: 17_510_000n,
				blockRef: 106n,
				blockTime: reorgTime,
				status: "final",
			});

			const detected18 = await kit.internalAdapter.createPaymentReceipt({
				provider: EVM_PROVIDER_ID,
				network: "base",
				asset_id: usdc.id,
				asset_amount: "17510000",
				provider_transaction_id: `${txHash}:18`,
				payment_reference: `${txHash}:18`,
				amount: 1_751,
				currency: Currency.USD,
				provider_transaction_time: "20261126100400",
				occurred_at: Math.floor(reorgTime.getTime() / 1000),
				account: receivingAccount,
				payer_phone_number: "",
				payer_type: "address",
				payer_identifier: SENDER_ADDRESS,
				payer_is_masked: false,
				status: "DETECTED",
				raw: {
					transaction: txHash,
					verification: { status: "pending", trust: "seen" },
				},
			});

			const verified = await runWithClock(fixedClock(reorgTime), () =>
				handleReceiptVerify(
					{ receipt_id: detected18.id, network: "base" },
					workerDeps,
				),
			);
			expect(verified).toMatchObject({ status: "final", matched: false });

			const parked18 = await kit.internalAdapter.findPaymentReceiptById(
				detected18.id,
			);
			expect(parked18?.status).toBe("NEEDS_REVIEW");
			expect(parked18?.review_reason).toBe(RELOCATED_TRANSFER_REVIEW_REASON);
			expect(
				z
					.looseObject({
						origin: z.looseObject({ blockId: z.string().min(1) }),
					})
					.safeParse(parked18?.raw).success,
			).toBe(true);

			const receipt18Id = addPrefix("payment_receipts", detected18.id);
			const resolveBlocked = await runWithClock(fixedClock(reorgTime), () =>
				apiRequest("POST", `/payment_receipts/${receipt18Id}/resolve`, {
					idempotencyKey: "verify-gap-resolve-18",
					body: {
						actor: "ops@example.com",
						action: "credit_customer",
						customer: customer.id,
						note: "Attempt manual resolve before recheck",
					},
				}),
			);
			expect(resolveBlocked.status).toBe(409);
			expect(errorBodySchema.parse(resolveBlocked.json).error.code).toBe(
				RELOCATED_TRANSFER_CONFLICT_CODE,
			);

			const creditBlocked = await runWithClock(fixedClock(reorgTime), () =>
				apiRequest("POST", `/payment_receipts/${receipt18Id}/credit`, {
					body: { customer: customer.id },
				}),
			);
			expect(creditBlocked.status).toBe(409);
			expect(errorBodySchema.parse(creditBlocked.json).error.code).toBe(
				RELOCATED_TRANSFER_CONFLICT_CODE,
			);
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(1_751);
		});

		test("concurrent recheck, observe, verify, resolve, and credit during reorg never exceed USD 17.51 and allow HTTP reversal then credit", async () => {
			const customer = await createCustomer("reorg-during-recheck-race");
			const usdc = findEvmNetworkById("base")?.assets[0];
			if (!usdc) throw new Error("the registry has no Base USDC");
			const txHash = `0x${"9".repeat(64)}`;
			const initialTime = new Date("2026-11-26T10:00:00.000Z");
			const reorgTime = new Date("2026-11-26T10:06:00.000Z");
			const recheckTime = new Date("2026-11-27T10:06:00.000Z");
			const { transfers, receivingAccount, workerDeps, observe } =
				baseTransferFixture();

			await observe(initialTime);
			transfers.push({
				network: "base",
				assetId: usdc.id,
				txId: txHash,
				eventIndex: 17,
				from: SENDER_ADDRESS,
				to: receivingAccount,
				amount: 17_510_000n,
				blockRef: 102n,
				blockTime: initialTime,
				status: "final",
			});
			await observe(initialTime);

			const receipt17 =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					EVM_PROVIDER_ID,
					"base",
					`${txHash}:17`,
				);
			const firstCredit = await runWithClock(fixedClock(initialTime), () =>
				apiRequest(
					"POST",
					`/payment_receipts/${addPrefix("payment_receipts", receipt17!.id)}/resolve`,
					{
						idempotencyKey: "race-credit-17",
						body: {
							actor: "ops@example.com",
							action: "credit_customer",
							customer: customer.id,
							note: "Credit log 17 block 102",
						},
					},
				),
			);
			expect(firstCredit.status).toBe(200);
			const intent17Id = paymentReceiptResponseSchema.parse(
				firstCredit.json,
			).payment_intent_id!;

			transfers.splice(0, transfers.length, {
				network: "base",
				assetId: usdc.id,
				txId: txHash,
				eventIndex: 18,
				from: SENDER_ADDRESS,
				to: receivingAccount,
				amount: 17_510_000n,
				blockRef: 106n,
				blockTime: reorgTime,
				status: "final",
			});
			await observe(reorgTime);
			const receipt18 =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					EVM_PROVIDER_ID,
					"base",
					`${txHash}:18`,
				);
			expect(receipt18?.status).toBe("NEEDS_REVIEW");
			expect(receipt18?.review_reason).toBe(RELOCATED_TRANSFER_REVIEW_REASON);
			const receipt18Id = addPrefix("payment_receipts", receipt18!.id);

			const [recheckRes, , verifyRes, resolveA, resolveB, creditRes] =
				await runWithClock(fixedClock(recheckTime), () =>
					Promise.all([
						handleReceiptRecheck(
							{ receipt_id: receipt17!.id, network: "base" },
							workerDeps,
						),
						observe(recheckTime),
						handleReceiptVerify(
							{ receipt_id: receipt18!.id, network: "base" },
							workerDeps,
						),
						apiRequest("POST", `/payment_receipts/${receipt18Id}/resolve`, {
							idempotencyKey: "race-resolve-18-a",
							body: {
								actor: "ops-a@example.com",
								action: "credit_customer",
								customer: customer.id,
								note: "Concurrent retry A",
							},
						}),
						apiRequest("POST", `/payment_receipts/${receipt18Id}/resolve`, {
							idempotencyKey: "race-resolve-18-b",
							body: {
								actor: "ops-b@example.com",
								action: "credit_customer",
								customer: customer.id,
								note: "Concurrent retry B",
							},
						}),
						apiRequest("POST", `/payment_receipts/${receipt18Id}/credit`, {
							body: { customer: customer.id },
						}),
					]),
				);

			expect(recheckRes).toEqual({
				status: "flagged_missing",
				receiptId: receipt17!.id,
				reviewReason: "settled_transfer_missing",
			});
			expect(verifyRes).toMatchObject({ status: "final", matched: false });
			expect(resolveA.status).toBe(409);
			expect(resolveB.status).toBe(409);
			expect(creditRes.status).toBe(409);
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(1_751);

			const reversalRequested = await runWithClock(
				fixedClock(recheckTime),
				() =>
					apiRequest(
						"POST",
						`/payment_intents/${intent17Id}/external_reversals`,
						{
							idempotencyKey: "race-reverse-17",
							body: {
								actor: "ops-a@example.com",
								note: "Reorg moved transfer from log 17 block 102 to log 18 block 106",
							},
						},
					),
			);
			expect(reversalRequested.status).toBe(202);
			const approval = operatorApprovalResponseSchema.parse(
				reversalRequested.json,
			);
			const approvalDone = await runWithClock(fixedClock(recheckTime), () =>
				apiRequest("POST", `/operator_approvals/${approval.id}/approve`, {
					body: { actor: "ops-b@example.com" },
				}),
			);
			expect(approvalDone.status).toBe(200);
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(0);

			const credit18AfterReversal = await runWithClock(
				fixedClock(recheckTime),
				() =>
					apiRequest("POST", `/payment_receipts/${receipt18Id}/resolve`, {
						idempotencyKey: "race-credit-18-final",
						body: {
							actor: "ops-a@example.com",
							action: "credit_customer",
							customer: customer.id,
							note: "Credit canonical log 18 block 106 after reversing log 17",
						},
					}),
			);
			expect(credit18AfterReversal.status).toBe(200);
			expect(
				await readCustomerBalance(
					getAdapterOperations(kit.adapter),
					customer.id,
					Currency.USD,
				),
			).toBe(1_751);
			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			const inflows = await reconcileInflows(kit.adapter, {
				from: new Date("2026-11-25T00:00:00.000Z"),
				to: new Date("2026-11-28T00:00:00.000Z"),
			});
			const usdBucket = inflows.find((row) => row.currency === Currency.USD);
			expect(usdBucket).toBeDefined();
			expect(usdBucket?.difference).toBe(0);
		});

		test.each([
			{ relocated: false, label: "same tx and block" },
			{ relocated: true, label: "reorged to a later block" },
		])(
			"automated settlement handles two equal USD 17.51 logs when $label",
			async ({ relocated }) => {
				const usdc = findEvmNetworkById("base")?.assets[0];
				if (!usdc) throw new Error("the registry has no Base USDC");
				const at = new Date("2026-11-26T10:00:00.000Z");
				const customer = await createCustomer(
					relocated ? "held-reorg" : "held-same-block",
				);
				const { transfers, receivingAccount, observe } = baseTransferFixture();
				await observe(at);

				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 3_502,
					currency: Currency.USD,
					customer_id: customer.id,
					provider: EVM_PROVIDER_ID,
				});
				const attempt = await kit.internalAdapter.createPaymentAttempt({
					payment_intent_id: intent.id,
					provider: EVM_PROVIDER_ID,
					network: "base",
					flow: "PAYER_TRANSFER",
					status: "PENDING",
					amount: 3_502,
					currency: Currency.USD,
					asset_id: usdc.id,
					asset_symbol: usdc.symbol,
					asset_decimals: usdc.decimals,
					asset_unit: Currency.USD,
					asset_amount: 35_020_000n,
					asset_offset: 0n,
					asset_amount_received: 0n,
					account: receivingAccount,
					payer_identifier: null,
					hint_reference: null,
					next_action: null,
					expires_at: new Date(at.getTime() + 60 * 60_000),
					raw: {},
				});
				await kit.pool.query(
					"update payment_attempts set created_at = $1, updated_at = $1 where id = $2",
					[at, stripPrefix(attempt.id)],
				);
				const group = await kit.internalAdapter.lockPaymentReservationGroup!({
					provider: EVM_PROVIDER_ID,
					network: "base",
					account: receivingAccount,
					asset_id: usdc.id,
					step_amount: 17_510_000n,
				});
				await kit.internalAdapter.createPaymentAttemptMatchKey!({
					attempt_id: stripPrefix(attempt.id),
					provider: EVM_PROVIDER_ID,
					network: "base",
					match_key: amountMatchKey({
						recipient: receivingAccount,
						assetId: usdc.id,
						amount: 17_510_000n,
					}),
					group_id: group.id,
					offset: 0n,
				});

				const txHash = `0x${(relocated ? "7" : "8").repeat(64)}`;
				if (relocated) {
					transfers.push({
						network: "base",
						assetId: usdc.id,
						txId: txHash,
						eventIndex: 17,
						from: SENDER_ADDRESS,
						to: receivingAccount,
						amount: 17_510_000n,
						blockRef: 102n,
						blockTime: at,
						status: "final",
					});
					await observe(at);
					const receipt17 =
						await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
							EVM_PROVIDER_ID,
							"base",
							`${txHash}:17`,
						);
					expect(receipt17?.status).toBe("HELD");

					transfers.splice(0, transfers.length, {
						network: "base",
						assetId: usdc.id,
						txId: txHash,
						eventIndex: 18,
						from: SENDER_ADDRESS,
						to: receivingAccount,
						amount: 17_510_000n,
						blockRef: 106n,
						blockTime: new Date(at.getTime() + 60_000),
						status: "final",
					});
					await observe(new Date(at.getTime() + 60_000));
				} else {
					transfers.push(
						{
							network: "base",
							assetId: usdc.id,
							txId: txHash,
							eventIndex: 17,
							from: SENDER_ADDRESS,
							to: receivingAccount,
							amount: 17_510_000n,
							blockRef: 102n,
							blockTime: at,
							status: "final",
						},
						{
							network: "base",
							assetId: usdc.id,
							txId: txHash,
							eventIndex: 18,
							from: SENDER_ADDRESS,
							to: receivingAccount,
							amount: 17_510_000n,
							blockRef: 102n,
							blockTime: at,
							status: "final",
						},
					);
					await observe(at);
				}

				const receipt18 =
					await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
						EVM_PROVIDER_ID,
						"base",
						`${txHash}:18`,
					);
				const updatedAttempt = await kit.internalAdapter.findPaymentAttempt(
					attempt.id,
				);
				const updatedIntent = await kit.internalAdapter.findPaymentIntentById(
					intent.id,
				);

				if (relocated) {
					expect(receipt18?.status).toBe("NEEDS_REVIEW");
					expect(receipt18?.review_reason).toBe(
						RELOCATED_TRANSFER_REVIEW_REASON,
					);
					expect(updatedAttempt?.status).toBe("PENDING");
					expect(updatedAttempt?.asset_amount_received).toBe(17_510_000n);
					expect(updatedIntent?.status).toBe("REQUIRES_CONFIRMATION");
				} else {
					expect(receipt18?.status).toBe("SETTLED");
					expect(updatedAttempt?.status).toBe("SUCCEEDED");
					expect(updatedAttempt?.asset_amount_received).toBe(35_020_000n);
					expect(updatedIntent?.status).toBe("SUCCEEDED");
				}
			},
		);
	},
);
