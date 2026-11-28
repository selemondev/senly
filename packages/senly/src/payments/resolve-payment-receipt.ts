import { ApiError } from "@senly/errors";
import {
	paymentIntentLifecycle,
	type PaymentReceiptEvent,
	type PaymentReceiptStatus,
	transitionPaymentReceipt,
} from "@senly/machines";
import {
	AuditAction,
	AuditActor,
	type Currency,
	currencyExponent,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import {
	applyBalanceToInvoice,
	BALANCE_FUNDING_INTENT_KIND,
	type CustomerBalanceApplication,
	creditBalance,
	lockCustomer,
	lockInvoiceForBalance,
} from "@/core/customer-balance";
import {
	attemptNextAction,
	formatNextAction,
} from "@/core/db/adapters/internal/responses/billing";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import {
	isLivePaymentAttempt,
	receiptPaidAsset,
	settleUnsolicitedAttempt,
} from "@/core/payments/attempts/attempt-rounds";
import {
	allocateReservationOffset,
	summarizeGroupOffsets,
} from "@/core/payments/attempts/offset-allocator";
import { movePaymentAttempt } from "@/core/payments/attempts/status";
import {
	MATCH_KEY_QUARANTINE_BUFFER_MS,
	matchKeyQuarantineMs,
} from "@/core/payments/attempts/windows";
import {
	BALANCE_FUNDING_SUCCEEDABLE_STATUSES,
	describePaymentReceipt,
} from "@/core/payments/credit-payment-receipt";
import { ledgerNetwork } from "@/core/payments/ledger-network";
import { amountMatchKey } from "@/core/payments/match-keys";
import {
	providerAmountStep,
	quantizeToAmountStep,
} from "@/core/payments/money-scale";
import { phoneNumberOfPayer } from "@/core/payments/payer-identifier";
import { paymentLineOptionsFor } from "@/core/payments/payment-line";
import { recordReceiptAllocation } from "@/core/payments/receipt-allocations";
import {
	asReceiptReviewSource,
	findHintingAttempts,
	isReceiptReviewableStatus,
	isReceiptScreeningBlocked,
	registryPayerCanonicalizer,
} from "@/core/payments/receipt-review";
import {
	assertConfirmedSettleCheck,
	foldSettleChecks,
} from "@/core/payments/settle-check";
import { settleReceipt } from "@/core/payments/settle-receipt";
import { PROVIDER_CATALOG } from "@/core/providers/catalog";
import type {
	EventResponse,
	PaymentReceiptCandidateAttempt,
	PaymentReceiptRemainder,
	PaymentReceiptResolution,
	PaymentReceiptResolutionAction,
	PaymentReceiptResponse,
} from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
} from "@/core/types/context";
import type { DbPaymentReceipt } from "@/core/types/db/schema/db";

const PAYMENT_SUCCEEDED_SOURCES = paymentIntentLifecycle.sources({
	type: "PAYMENT_SUCCEEDED",
});

const SETTLEABLE_INVOICE_STATUSES: ReadonlyArray<string> = [
	InvoiceStatus.OPEN,
	InvoiceStatus.UNCOLLECTIBLE,
];

const REVIEWABLE_STATUSES: PaymentReceiptStatus[] = [
	"UNMATCHED",
	"NEEDS_REVIEW",
];

const rawObjectSchema = z.record(z.string(), z.unknown()).catch({});
const heldReceiptIdsSchema = z
	.looseObject({
		held_receipt_ids: z.array(z.string().min(1)).catch([]),
	})
	.catch({ held_receipt_ids: [] });

interface ReceiptStatusChange {
	from: string;
	to: string;
	at: string;
}

interface ReceiptStatusPatch {
	status: PaymentReceiptStatus;
	status_changes: ReceiptStatusChange[];
}

type ReceiptResolutionAuditAfter = {
	status: string;
	action?: PaymentReceiptResolutionAction;
	customer_id?: string | null;
	payment_intent_id?: string | null;
	payment_attempt_id?: string | null;
	invoice_id?: string | null;
	remainder?: PaymentReceiptRemainder | null;
};

type ReceiptResolutionAuditMetadata = {
	actor: string;
	action: PaymentReceiptResolutionAction;
	note: string;
	request_id?: string;
};

type ReceiptCreditTransactionMetadata = {
	payment_receipt_id: string;
	invoice_number?: string;
};

const positiveBigIntSchema = z.bigint();
const digitsStringSchema = z.string();

const isLateSettleableAttempt = (
	attempt: Pick<PaymentAttemptRecord, "status">,
): boolean => attempt.status === "FAILED" || attempt.status === "SUPERSEDED";

const parsePositiveBigInt = (
	value: bigint | string | number | null | undefined,
): bigint => {
	const asBig = positiveBigIntSchema.safeParse(value);
	if (asBig.success) return asBig.data > 0n ? asBig.data : 0n;
	const asStr = digitsStringSchema.safeParse(value);
	if (asStr.success && /^\d+$/.test(asStr.data.trim())) {
		return BigInt(asStr.data.trim());
	}
	return 0n;
};

const catalogProviderOrUndefined = (provider: string): string | undefined =>
	PROVIDER_CATALOG.some((entry) => entry.adapterId === provider)
		? provider
		: undefined;

const allocateCaptureAcrossReceipts = (
	receipts: readonly { id: string; amount: number }[],
	totalMinorAmount: number,
): { receiptId: string; amount: number }[] => {
	if (receipts.length === 0 || totalMinorAmount <= 0) return [];
	const allocations: { receiptId: string; amount: number }[] = [];
	let remaining = totalMinorAmount;
	for (const receipt of receipts) {
		if (remaining <= 0) break;
		const share = Math.min(Number(receipt.amount), remaining);
		if (share <= 0) continue;
		allocations.push({ receiptId: receipt.id, amount: share });
		remaining -= share;
	}
	if (remaining > 0 && allocations.length > 0) {
		allocations[allocations.length - 1]!.amount += remaining;
	}
	return allocations;
};

const buildStatusPatch = (
	row: DbPaymentReceipt,
	event: PaymentReceiptEvent,
	at: Date,
): ReceiptStatusPatch => {
	// SAFETY: payment_receipts.status is constrained to the PaymentReceiptStatus enum.
	const current = row.status as PaymentReceiptStatus;
	const nextStatus = transitionPaymentReceipt(current, event);
	// SAFETY: payment_receipts.status_changes is an array of status transition entries.
	const existing = Array.isArray(row.status_changes)
		? (row.status_changes as ReceiptStatusChange[])
		: [];
	return {
		status: nextStatus,
		status_changes: [
			...existing,
			{ from: current, to: nextStatus, at: at.toISOString() },
		],
	};
};

const defaultStepForAttempt = (
	attempt: Pick<PaymentAttemptRecord, "asset_decimals" | "currency">,
): bigint => {
	const exp = currencyExponent(attempt.currency);
	const shift = Math.max(0, attempt.asset_decimals - exp);
	return 10n ** BigInt(shift);
};

const reserveRemainderForAttempt = async (
	context: Pick<PaymentContext, "adapter" | "internalAdapter"> &
		Partial<Pick<PaymentContext, "paymentRegistry">>,
	lockedAttempt: PaymentAttemptRecord,
	newReceivedBase: bigint,
	heldReceiptIds: readonly string[],
	currentTime: Date,
	testClock: boolean,
): Promise<PaymentReceiptRemainder | null> => {
	const { internalAdapter } = context;
	if (
		!internalAdapter.lockPaymentReservationGroup ||
		!internalAdapter.createPaymentAttemptMatchKey
	) {
		return null;
	}
	const owner = context.paymentRegistry
		?.router()
		.byNetwork(lockedAttempt.network, { testClock });
	const asset = owner?.network.assets.find(
		(candidate) => candidate.id === lockedAttempt.asset_id,
	);
	const step = asset?.step ?? defaultStepForAttempt(lockedAttempt);
	const quarantineMs = owner
		? matchKeyQuarantineMs(owner.network)
		: MATCH_KEY_QUARANTINE_BUFFER_MS;
	const quarantineUntil = new Date(currentTime.getTime() + quarantineMs);
	const expectedStepAmount =
		lockedAttempt.asset_amount - lockedAttempt.asset_offset;
	const receivedWholeStep = (newReceivedBase / step) * step;
	const remainderStepAmount = expectedStepAmount - receivedWholeStep;
	if (remainderStepAmount <= 0n) return null;

	const rawAttemptId = stripPrefix(lockedAttempt.id);
	const existingKeys =
		internalAdapter.listPaymentAttemptMatchKeysForAttempt !== undefined
			? await internalAdapter.listPaymentAttemptMatchKeysForAttempt(
					rawAttemptId,
				)
			: [];
	const group = await internalAdapter.lockPaymentReservationGroup({
		provider: lockedAttempt.provider,
		network: lockedAttempt.network,
		account: lockedAttempt.account,
		asset_id: lockedAttempt.asset_id,
		step_amount: remainderStepAmount,
	});
	const activeSameGroup = existingKeys.find(
		(key) => key.active && key.group_id === group.id,
	);
	if (activeSameGroup) {
		const existingOffset = activeSameGroup.offset ?? 0n;
		return {
			attempt_id: lockedAttempt.id,
			amount: (remainderStepAmount + existingOffset).toString(),
			offset: existingOffset.toString(),
			match_key: activeSameGroup.match_key,
		};
	}
	if (internalAdapter.releasePaymentAttemptMatchKeyById) {
		for (const key of existingKeys) {
			if (key.active && key.group_id !== null && key.group_id !== group.id) {
				await internalAdapter.releasePaymentAttemptMatchKeyById(key.id, {
					released_at: currentTime,
					quarantine_until: quarantineUntil,
				});
			}
		}
	}
	await internalAdapter.freePaymentAttemptMatchKeys(group.id, currentTime);
	const groupKeys =
		internalAdapter.listPaymentAttemptMatchKeysForGroup !== undefined
			? await internalAdapter.listPaymentAttemptMatchKeysForGroup(group.id)
			: await internalAdapter.listReservedPaymentAttemptMatchKeysForGroup(
					group.id,
				);
	const { reservedOffsets, lastReleasedAtByOffset } =
		summarizeGroupOffsets(groupKeys);
	const offset = allocateReservationOffset({
		step,
		reservedOffsets,
		lastReleasedAtByOffset,
	});
	if (offset === null) {
		throw new ApiError(
			`All payment reservation slots for the remainder on ${lockedAttempt.network} are temporarily in use. Retry shortly.`,
			"PAYMENT_RESERVATION_CAPACITY_EXHAUSTED",
			503,
			{ network: lockedAttempt.network, asset: lockedAttempt.asset_id },
		);
	}
	const remainderAmount = remainderStepAmount + offset;
	const matchKey = amountMatchKey({
		recipient: lockedAttempt.account,
		assetId: lockedAttempt.asset_id,
		amount: remainderAmount,
	});
	await internalAdapter.createPaymentAttemptMatchKey({
		attempt_id: rawAttemptId,
		provider: lockedAttempt.provider,
		network: lockedAttempt.network,
		match_key: matchKey,
		group_id: group.id,
		offset,
	});
	const currentNextAction = attemptNextAction(lockedAttempt);
	const updatedNextAction =
		currentNextAction?.type === "send_transfer"
			? formatNextAction(
					{
						type: "send_transfer",
						network: currentNextAction.network,
						assetId: currentNextAction.asset_id,
						recipient: currentNextAction.recipient,
						amount: remainderAmount,
						paymentUri: null,
						reference: currentNextAction.reference,
					},
					lockedAttempt.expires_at,
				)
			: formatNextAction(
					{
						type: "send_transfer",
						network: lockedAttempt.network,
						assetId: lockedAttempt.asset_id,
						recipient: lockedAttempt.account,
						amount: remainderAmount,
						paymentUri: null,
						reference: null,
					},
					lockedAttempt.expires_at,
				);
	const attemptRaw = rawObjectSchema.parse(lockedAttempt.raw);
	await internalAdapter.updatePaymentAttemptStatusIfCurrent(
		lockedAttempt.id,
		[lockedAttempt.status],
		{
			status: lockedAttempt.status,
			asset_amount_received: newReceivedBase,
			checked_at: currentTime,
			next_action: updatedNextAction,
			raw: {
				...attemptRaw,
				held_receipt_ids: [...heldReceiptIds],
				remainder_amount: remainderAmount.toString(),
				remainder_offset: offset.toString(),
				remainder_match_key: matchKey,
			},
		},
	);
	return {
		attempt_id: lockedAttempt.id,
		amount: remainderAmount.toString(),
		offset: offset.toString(),
		match_key: matchKey,
	};
};

export const resolveReceiptClockId = async (
	internalAdapter: InternalAdapter,
	target: { customerId?: string; paymentAttemptId?: string },
): Promise<string | null> => {
	if (target.customerId !== undefined) {
		const customer = await internalAdapter.findCustomerById(target.customerId);
		return customer?.test_clock_id ?? null;
	}
	if (target.paymentAttemptId === undefined) return null;
	const attempt = await internalAdapter.findPaymentAttempt(
		target.paymentAttemptId,
	);
	if (!attempt) return null;
	const intent = await internalAdapter.findPaymentIntentById(
		attempt.payment_intent_id,
	);
	return intent?.test_clock_id ?? null;
};

export interface ResolvePaymentReceiptInput {
	receiptId: string;
	actor: string;
	action: PaymentReceiptResolutionAction;
	note: string;
	paymentAttemptId?: string;
	customerId?: string;
	applyToInvoiceId?: string;
	overrideScreening?: boolean;
	confirmCompetingHints?: boolean;
	transferPredatesAttempt?: boolean;
}

export interface ResolvePaymentReceiptResult {
	receipt: PaymentReceiptResponse;
	events: EventResponse[];
	application: CustomerBalanceApplication | null;
	remainder: PaymentReceiptRemainder | null;
}

export type ResolvePaymentReceiptContext = Pick<
	PaymentContext,
	"adapter" | "internalAdapter" | "options" | "logger" | "version"
> &
	Partial<Pick<PaymentContext, "paymentRegistry" | "networkDirectory">> & {
		requestId?: string;
	};

export const checkReceiptResolvable = async (
	context: Pick<ResolvePaymentReceiptContext, "adapter" | "paymentRegistry">,
	receiptRow: DbPaymentReceipt,
	input: Pick<
		ResolvePaymentReceiptInput,
		"action" | "overrideScreening" | "confirmCompetingHints"
	>,
): Promise<PaymentReceiptCandidateAttempt[]> => {
	const publicReceiptId = addPrefix("payment_receipts", receiptRow.id);
	const receiptReviewSource = asReceiptReviewSource(receiptRow);
	if (
		input.action !== "ignore" &&
		isReceiptScreeningBlocked(receiptReviewSource) &&
		input.overrideScreening !== true
	) {
		throw new ApiError(
			`Payment receipt ${publicReceiptId} failed screening; pass override_screening: true to resolve it`,
			"PAYMENT_RECEIPT_SCREENING_BLOCKED",
			409,
			{ review_reason: receiptRow.review_reason },
		);
	}
	const hintingAttempts = await findHintingAttempts(
		context.adapter,
		receiptReviewSource,
		registryPayerCanonicalizer(context.paymentRegistry),
	);
	if (hintingAttempts.length >= 2 && input.confirmCompetingHints !== true) {
		throw new ApiError(
			`Payment receipt ${publicReceiptId} has ${hintingAttempts.length} competing hinting attempts; pass confirm_competing_hints: true to confirm`,
			"PAYMENT_RECEIPT_COMPETING_HINTS",
			409,
			{
				count: hintingAttempts.length,
				hinting_attempt_ids: hintingAttempts.map((item) => item.attempt_id),
			},
		);
	}
	return hintingAttempts;
};

export const resolvePaymentReceipt = async (
	context: ResolvePaymentReceiptContext,
	input: ResolvePaymentReceiptInput,
	audit: {
		ipAddress?: string;
		userAgent?: string;
	} = {},
): Promise<ResolvePaymentReceiptResult> => {
	const { adapter, internalAdapter } = context;
	const ops = getAdapterOperations(adapter);
	const rawReceiptId = stripPrefix(input.receiptId);
	const publicReceiptId = addPrefix("payment_receipts", rawReceiptId);
	const currentTime = now();
	const resolvedAtUnix =
		toUnix(currentTime) ?? Math.floor(currentTime.getTime() / 1000);
	const lineOptions = {
		networkDirectory: context.networkDirectory,
		...paymentLineOptionsFor(context.paymentRegistry),
	};

	const buildResolution = (
		extra: Pick<PaymentReceiptResolution, "payment_attempt_id" | "customer_id">,
	): PaymentReceiptResolution => {
		const resolved: PaymentReceiptResolution = {
			action: input.action,
			actor: input.actor,
			note: input.note,
			resolved_at: resolvedAtUnix,
			payment_attempt_id: extra.payment_attempt_id,
			customer_id: extra.customer_id,
		};
		if (input.overrideScreening) {
			resolved.override_screening = true;
		}
		if (input.confirmCompetingHints) {
			resolved.confirm_competing_hints = true;
		}
		if (input.transferPredatesAttempt) {
			resolved.transfer_predates_attempt = true;
		}
		return resolved;
	};

	return runWithTransaction(
		adapter,
		async (): Promise<ResolvePaymentReceiptResult> => {
			const [receiptRow] = await ops.findMany(
				"payment_receipts",
				[{ field: "id", value: rawReceiptId }],
				{ limit: 1, lock: "update" },
			);
			if (!receiptRow) {
				throw new ApiError(
					`No payment receipt found with id: '${publicReceiptId}'`,
					"PAYMENT_RECEIPT_NOT_FOUND",
					404,
				);
			}
			if (!isReceiptReviewableStatus(receiptRow.status)) {
				throw new ApiError(
					`Payment receipt ${publicReceiptId} has status ${receiptRow.status} and cannot be resolved; only UNMATCHED or NEEDS_REVIEW receipts are reviewable`,
					"PAYMENT_RECEIPT_NOT_REVIEWABLE",
					409,
					{ status: receiptRow.status },
				);
			}

			await checkReceiptResolvable(context, receiptRow, input);

			const existingRaw = rawObjectSchema.parse(receiptRow.raw_payload);
			const prevStatus = receiptRow.status;

			const writeAuditLog = async (after: ReceiptResolutionAuditAfter) => {
				const auditMetadata: ReceiptResolutionAuditMetadata = {
					actor: input.actor,
					action: input.action,
					note: input.note,
				};
				if (context.requestId) {
					auditMetadata.request_id = context.requestId;
				}
				await internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.API,
					actor_id: input.actor,
					object_type: "payment_receipt",
					object_id: publicReceiptId,
					changes: {
						before: { status: prevStatus },
						after,
					},
					api_version: context.version,
					ip_address: audit.ipAddress,
					user_agent: audit.userAgent,
					metadata: auditMetadata,
				});
			};

			if (input.action === "ignore") {
				const resolution = buildResolution({
					payment_attempt_id: null,
					customer_id: null,
				});
				const statusPatch = buildStatusPatch(
					receiptRow,
					{ type: "IGNORE" },
					currentTime,
				);
				const updated = await ops.update(
					"payment_receipts",
					[
						{ field: "id", value: rawReceiptId },
						{ field: "status", value: REVIEWABLE_STATUSES, operator: "in" },
					],
					{
						...statusPatch,
						raw_payload: {
							...existingRaw,
							resolution,
						},
						updated_at: realClock.now(),
					},
				);
				if (!updated) {
					throw new ApiError(
						`Payment receipt ${publicReceiptId} is no longer reviewable`,
						"PAYMENT_RECEIPT_NOT_REVIEWABLE",
						409,
					);
				}
				await writeAuditLog({ status: updated.status });
				const receipt = await describePaymentReceipt(
					adapter,
					updated,
					lineOptions,
				);
				return {
					receipt: { ...receipt, resolution },
					events: [],
					application: null,
					remainder: null,
				};
			}

			if (input.action === "credit_customer") {
				if (!input.customerId) {
					throw new ApiError(
						"customer is required when action is credit_customer",
						"VALIDATION_ERROR",
						400,
					);
				}
				const targetInvoice = input.applyToInvoiceId
					? await ops.findOne("invoices", [
							{ field: "id", value: stripPrefix(input.applyToInvoiceId) },
						])
					: null;
				if (input.applyToInvoiceId && !targetInvoice) {
					throw new ApiError(
						`No invoice found with id: '${input.applyToInvoiceId}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}
				if (
					targetInvoice &&
					targetInvoice.customer_id !== stripPrefix(input.customerId)
				) {
					throw new ApiError(
						`Invoice ${addPrefix("invoices", targetInvoice.id)} belongs to another customer`,
						"INVOICE_CUSTOMER_MISMATCH",
						400,
					);
				}
				const locked = targetInvoice
					? await lockInvoiceForBalance(
							internalAdapter,
							adapter,
							targetInvoice.id,
						)
					: null;
				const customer =
					locked?.customer ?? (await lockCustomer(adapter, input.customerId));
				const invoice = locked?.invoice ?? null;
				if (customer.deleted) {
					throw new ApiError(
						`No customer found with id: '${input.customerId}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}
				if (invoice && !SETTLEABLE_INVOICE_STATUSES.includes(invoice.status)) {
					throw new ApiError(
						`Invoice ${addPrefix("invoices", invoice.id)} is ${invoice.status}; only ${SETTLEABLE_INVOICE_STATUSES.join(" or ")} invoices accept a balance`,
						"INVOICE_NOT_OPEN",
						409,
					);
				}

				const customerId = addPrefix("customers", customer.id);
				const receiptAmount = Number(receiptRow.amount);
				// SAFETY: payment_receipts.currency is validated by ISO-4217 check constraint.
				const currency = receiptRow.currency as Currency;
				const receiptNumber = receiptRow.provider_transaction_id;
				const writer = {
					apiVersion: context.version,
					requestId: context.requestId ?? null,
					paymentRegistry: context.paymentRegistry,
				};

				const createdIntent = await internalAdapter.createPaymentIntent(
					{
						amount: receiptAmount,
						currency,
						phone_number:
							phoneNumberOfPayer(receiptRow) ??
							customer.phone_number ??
							undefined,
						customer_id: customerId,
						provider:
							catalogProviderOrUndefined(receiptRow.provider) ??
							receiptRow.provider,
						description: `Receipt ${receiptNumber} resolved to customer balance`,
						metadata: {
							kind: BALANCE_FUNDING_INTENT_KIND,
							payment_receipt_id: publicReceiptId,
							resolution_actor: input.actor,
						},
					},
					{ receivedPayment: true },
				);
				const transitionedIntent =
					await internalAdapter.updatePaymentIntentStatusIfCurrent(
						createdIntent.id,
						BALANCE_FUNDING_SUCCEEDABLE_STATUSES,
						{
							status: PaymentIntentStatus.SUCCEEDED,
							completed_at: currentTime,
						},
					);
				if (!transitionedIntent) {
					throw new Error(
						`Balance-funding payment intent ${createdIntent.id} left REQUIRES_CONFIRMATION before succeeding`,
					);
				}
				const attempt = await settleUnsolicitedAttempt(
					{
						adapter,
						internalAdapter,
						paymentRegistry: context.paymentRegistry,
					},
					transitionedIntent,
					receiptNumber,
					publicReceiptId,
					{
						provider: receiptRow.provider || undefined,
						account: receiptRow.receiver_account_id || undefined,
						paid: receiptPaidAsset(
							context.paymentRegistry,
							receiptRow,
							transitionedIntent.test_clock_id != null,
						),
						providerMetadata: {
							payment_receipt_id: publicReceiptId,
							provider_receipt_number: receiptNumber,
						},
					},
				);
				const paymentIntent =
					(await internalAdapter.findPaymentIntentById(createdIntent.id)) ??
					transitionedIntent;

				const txMetadata: ReceiptCreditTransactionMetadata = {
					payment_receipt_id: publicReceiptId,
				};
				if (invoice) {
					txMetadata.invoice_number = invoice.number;
				}
				const transaction = await internalAdapter.createTransaction({
					customer_id: customerId,
					payment_intent_id: paymentIntent.id,
					amount: receiptAmount,
					currency,
					type: Transaction.PAYMENT,
					status: TransactionStatus.COMPLETED,
					provider: receiptRow.provider,
					provider_reference: receiptNumber,
					provider_metadata: { payment_receipt_id: publicReceiptId },
					description: `Receipt ${receiptNumber} resolved to customer balance`,
					metadata: txMetadata,
				});

				const credit = await creditBalance(
					internalAdapter,
					adapter,
					{
						customerId,
						type: "PAYMENT_RECEIPT",
						amount: receiptAmount,
						currency,
						paymentReceiptId: publicReceiptId,
						paymentIntentId: paymentIntent.id,
						transactionId: transaction.id,
						fundedByProvider: ledgerNetwork(receiptRow.provider),
						settlementStep: providerAmountStep(
							context.paymentRegistry?.router(),
							receiptRow.provider,
							currency,
						),
						effectiveAt: receiptRow.occurred_at,
						postedAt: currentTime,
						description: `Payment receipt ${receiptNumber}`,
					},
					writer,
				);

				const application = invoice
					? await applyBalanceToInvoice(
							internalAdapter,
							adapter,
							{
								invoiceId: addPrefix("invoices", invoice.id),
								onPaymentInProgress: "throw",
							},
							writer,
						)
					: null;

				const resolution = buildResolution({
					payment_attempt_id: attempt?.id ?? null,
					customer_id: customerId,
				});
				const statusPatch = buildStatusPatch(
					receiptRow,
					{ type: "SETTLE" },
					currentTime,
				);
				const receiptPatch: Partial<DbPaymentReceipt> = {
					...statusPatch,
					payment_intent_id: stripPrefix(paymentIntent.id),
					transaction_record_id: stripPrefix(transaction.id),
					settled_at: currentTime,
					settled_amount: receiptAmount,
					settled_currency: currency,
					raw_payload: {
						...existingRaw,
						resolution,
					},
					updated_at: realClock.now(),
				};
				if (invoice && application && application.applied > 0) {
					receiptPatch.matched_invoice_id = invoice.id;
				}
				const updated = await ops.update(
					"payment_receipts",
					[
						{ field: "id", value: rawReceiptId },
						{ field: "status", value: REVIEWABLE_STATUSES, operator: "in" },
					],
					receiptPatch,
				);
				if (!updated) {
					throw new ApiError(
						`Payment receipt ${publicReceiptId} is no longer reviewable`,
						"PAYMENT_RECEIPT_NOT_REVIEWABLE",
						409,
					);
				}

				await recordReceiptAllocation(adapter, {
					receiptId: rawReceiptId,
					paymentIntentId: paymentIntent.id,
					attemptId: attempt?.id ?? null,
					amount: receiptAmount,
					currency,
					settledAt: currentTime,
					updateReceiptSettled: false,
				});

				const receipt = await describePaymentReceipt(
					adapter,
					updated,
					lineOptions,
				);
				const requestId = context.requestId ?? undefined;
				const intentCreatedEvent = await internalAdapter.createEvent({
					type: EventsEnum.PAYMENT_INTENT_CREATED,
					data: { payment_intent: paymentIntent },
					object_type: "payment_intent",
					object_id: paymentIntent.id,
					api_version: context.version,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_INTENT_CREATED,
						paymentIntent.id,
					),
				});
				const intentSucceededEvent = await internalAdapter.createEvent({
					type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
					data: { payment_intent: paymentIntent },
					object_type: "payment_intent",
					object_id: paymentIntent.id,
					api_version: context.version,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_INTENT_SUCCEEDED,
						paymentIntent.id,
					),
				});
				const transactionEvent = await internalAdapter.createEvent({
					type: EventsEnum.TRANSACTION_CREATED,
					data: { transaction },
					object_type: "transaction",
					object_id: transaction.id,
					api_version: context.version,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.TRANSACTION_CREATED,
						transaction.id,
					),
				});
				const creditedEvent = await internalAdapter.createEvent({
					type: EventsEnum.PAYMENT_RECEIPT_CREDITED,
					data: { payment_receipt: receipt },
					object_type: "payment_receipt",
					object_id: receipt.id,
					api_version: context.version,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_RECEIPT_CREDITED,
						receipt.id,
					),
				});

				await writeAuditLog({
					status: updated.status,
					customer_id: customerId,
					payment_intent_id: paymentIntent.id,
					invoice_id: receipt.invoice_id,
				});

				return {
					receipt: { ...receipt, resolution },
					events: [
						intentCreatedEvent,
						intentSucceededEvent,
						transactionEvent,
						...(credit.event ? [credit.event] : []),
						...(application?.events ?? []),
						creditedEvent,
					],
					application,
					remainder: null,
				};
			}

			// action === "apply_to_attempt"
			if (!input.paymentAttemptId) {
				throw new ApiError(
					"payment_attempt is required when action is apply_to_attempt",
					"VALIDATION_ERROR",
					400,
				);
			}
			const foundAttempt = await internalAdapter.findPaymentAttempt(
				input.paymentAttemptId,
			);
			if (!foundAttempt) {
				throw new ApiError(
					`No payment attempt found with id: '${input.paymentAttemptId}'`,
					"PAYMENT_ATTEMPT_NOT_FOUND",
					404,
				);
			}
			await internalAdapter.lockPaymentIntent(foundAttempt.payment_intent_id);
			const lockedIntent = await internalAdapter.findPaymentIntentById(
				foundAttempt.payment_intent_id,
			);
			const lockedAttempts = await internalAdapter.lockPaymentAttemptsForIntent(
				foundAttempt.payment_intent_id,
			);
			const lockedAttempt =
				lockedAttempts.find(
					(candidate) =>
						stripPrefix(candidate.id) === stripPrefix(foundAttempt.id),
				) ?? null;
			if (!lockedAttempt || !lockedIntent) {
				throw new ApiError(
					`No payment attempt found with id: '${input.paymentAttemptId}'`,
					"PAYMENT_ATTEMPT_NOT_FOUND",
					404,
				);
			}
			if (
				lockedIntent.status === PaymentIntentStatus.SUCCEEDED ||
				lockedIntent.status === PaymentIntentStatus.CANCELED ||
				(!isLivePaymentAttempt(lockedAttempt) &&
					!isLateSettleableAttempt(lockedAttempt))
			) {
				throw new ApiError(
					`Payment attempt ${lockedAttempt.id} cannot accept a receipt while attempt is ${lockedAttempt.status} and intent is ${lockedIntent.status}`,
					"PAYMENT_ATTEMPT_NOT_APPLICABLE",
					409,
					{
						attempt_status: lockedAttempt.status,
						payment_intent_status: lockedIntent.status,
					},
				);
			}
			if (
				lockedAttempt.currency !== receiptRow.currency ||
				lockedAttempt.network !== receiptRow.network ||
				lockedAttempt.asset_id !== receiptRow.asset_id
			) {
				throw new ApiError(
					`Payment attempt ${lockedAttempt.id} does not match receipt network, asset or currency`,
					"PAYMENT_ATTEMPT_NOT_APPLICABLE",
					409,
					{
						attempt_network: lockedAttempt.network,
						receipt_network: receiptRow.network,
						attempt_asset_id: lockedAttempt.asset_id,
						receipt_asset_id: receiptRow.asset_id,
					},
				);
			}

			if (
				receiptRow.occurred_at.getTime() < lockedAttempt.created_at.getTime() &&
				input.transferPredatesAttempt !== true
			) {
				throw new ApiError(
					`Payment receipt ${publicReceiptId} occurred before payment attempt ${lockedAttempt.id} was created; pass transfer_predates_attempt: true to apply it anyway`,
					"PAYMENT_RECEIPT_PREDATES_ATTEMPT",
					409,
					{
						receipt_occurred_at: toUnix(receiptRow.occurred_at),
						attempt_created_at: toUnix(lockedAttempt.created_at),
					},
				);
			}

			const incomingBase = parsePositiveBigInt(receiptRow.asset_amount);
			if (incomingBase <= 0n) {
				throw new ApiError(
					`Payment receipt ${publicReceiptId} has no positive asset_amount`,
					"PAYMENT_ATTEMPT_NOT_APPLICABLE",
					409,
				);
			}

			const attemptRaw = rawObjectSchema.parse(lockedAttempt.raw);
			const prevHeldIds =
				heldReceiptIdsSchema.parse(attemptRaw).held_receipt_ids;
			const newReceivedBase =
				lockedAttempt.asset_amount_received + incomingBase;
			const expectedBase =
				lockedAttempt.asset_amount > lockedAttempt.asset_offset
					? lockedAttempt.asset_amount - lockedAttempt.asset_offset
					: lockedAttempt.asset_amount;

			const resolution = buildResolution({
				payment_attempt_id: lockedAttempt.id,
				customer_id: lockedIntent.customer_id,
			});

			if (
				lockedAttempt.flow === "PAYER_TRANSFER" &&
				isLivePaymentAttempt(lockedAttempt) &&
				newReceivedBase < expectedBase
			) {
				const nextHeldIds = prevHeldIds.includes(rawReceiptId)
					? prevHeldIds
					: [...prevHeldIds, rawReceiptId];
				const statusPatch = buildStatusPatch(
					receiptRow,
					{ type: "HOLD" },
					currentTime,
				);
				const updated = await ops.update(
					"payment_receipts",
					[
						{ field: "id", value: rawReceiptId },
						{ field: "status", value: REVIEWABLE_STATUSES, operator: "in" },
					],
					{
						...statusPatch,
						raw_payload: {
							...existingRaw,
							held_for_attempt_id: lockedAttempt.id,
							held_for_payment_intent_id: lockedIntent.id,
							resolution,
						},
						updated_at: realClock.now(),
					},
				);
				if (!updated) {
					throw new ApiError(
						`Payment receipt ${publicReceiptId} is no longer reviewable`,
						"PAYMENT_RECEIPT_NOT_REVIEWABLE",
						409,
					);
				}

				const updatedAttempt =
					await internalAdapter.updatePaymentAttemptStatusIfCurrent(
						lockedAttempt.id,
						[lockedAttempt.status],
						{
							status: lockedAttempt.status,
							asset_amount_received: newReceivedBase,
							checked_at: currentTime,
							raw: {
								...attemptRaw,
								held_receipt_ids: nextHeldIds,
							},
						},
					);
				const remainder = await reserveRemainderForAttempt(
					context,
					updatedAttempt ?? lockedAttempt,
					newReceivedBase,
					nextHeldIds,
					currentTime,
					Boolean(lockedIntent.test_clock_id),
				);

				const receipt = await describePaymentReceipt(
					adapter,
					updated,
					lineOptions,
				);
				const heldEvent = await internalAdapter.createEvent({
					type: EventsEnum.PAYMENT_RECEIPT_HELD,
					data: { payment_receipt: receipt },
					object_type: "payment_receipt",
					object_id: receipt.id,
					api_version: context.version,
					request_id: context.requestId ?? undefined,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_RECEIPT_HELD,
						`${rawReceiptId}:HELD`,
					),
				});

				await writeAuditLog({
					status: updated.status,
					payment_attempt_id: lockedAttempt.id,
					payment_intent_id: lockedIntent.id,
					remainder,
				});

				return {
					receipt: { ...receipt, resolution, remainder },
					events: [heldEvent],
					application: null,
					remainder,
				};
			}

			const heldRows: DbPaymentReceipt[] = [];
			for (const heldId of prevHeldIds) {
				const heldRow = await ops.findOne("payment_receipts", [
					{ field: "id", value: stripPrefix(heldId) },
				]);
				if (heldRow && heldRow.status === "HELD") {
					heldRows.push(heldRow);
				}
			}
			const capturedReceipts = [
				...heldRows.map((row) => ({ id: row.id, amount: Number(row.amount) })),
				{ id: rawReceiptId, amount: Number(receiptRow.amount) },
			];
			const captureStep = providerAmountStep(
				context.paymentRegistry?.router(),
				receiptRow.provider,
				lockedIntent.currency,
			);
			const captureTargetAmount = quantizeToAmountStep(
				lockedIntent.amount,
				captureStep,
			);
			const settledAllocations = allocateCaptureAcrossReceipts(
				capturedReceipts,
				captureTargetAmount,
			);
			const allocationByReceiptId = new Map(
				settledAllocations.map((entry) => [entry.receiptId, entry.amount]),
			);
			const matchedInvoiceRawId = lockedIntent.invoice_id
				? stripPrefix(lockedIntent.invoice_id)
				: null;

			for (const heldRow of heldRows) {
				const heldStatusPatch = buildStatusPatch(
					heldRow,
					{ type: "SETTLE" },
					currentTime,
				);
				await ops.update(
					"payment_receipts",
					[{ field: "id", value: heldRow.id }],
					{
						...heldStatusPatch,
						payment_intent_id: stripPrefix(lockedIntent.id),
						matched_invoice_id: matchedInvoiceRawId,
						settled_at: currentTime,
						settled_amount:
							allocationByReceiptId.get(heldRow.id) ?? Number(heldRow.amount),
						settled_currency: lockedIntent.currency,
						updated_at: realClock.now(),
					},
				);
			}

			const statusPatch = buildStatusPatch(
				receiptRow,
				{ type: "SETTLE" },
				currentTime,
			);
			const updatedReceipt = await ops.update(
				"payment_receipts",
				[
					{ field: "id", value: rawReceiptId },
					{ field: "status", value: REVIEWABLE_STATUSES, operator: "in" },
				],
				{
					...statusPatch,
					payment_intent_id: stripPrefix(lockedIntent.id),
					matched_invoice_id: matchedInvoiceRawId,
					settled_at: currentTime,
					settled_amount:
						allocationByReceiptId.get(rawReceiptId) ??
						Number(receiptRow.amount),
					settled_currency: lockedIntent.currency,
					raw_payload: {
						...existingRaw,
						resolution,
					},
					updated_at: realClock.now(),
				},
			);
			if (!updatedReceipt) {
				throw new ApiError(
					`Payment receipt ${publicReceiptId} is no longer reviewable`,
					"PAYMENT_RECEIPT_NOT_REVIEWABLE",
					409,
				);
			}

			await movePaymentAttempt(
				{ adapter, internalAdapter },
				lockedAttempt,
				isLivePaymentAttempt(lockedAttempt)
					? { type: "SETTLE" }
					: { type: "SETTLE_LATE" },
				{
					receipt_id: rawReceiptId,
					asset_amount_received: newReceivedBase,
					checked_at: currentTime,
					next_check_at: null,
					raw: {
						...attemptRaw,
						provider_receipt_number: receiptRow.provider_transaction_id,
						resolved_by_actor: input.actor,
					},
				},
			);
			await internalAdapter.setPaymentIntentLatestAttempt(
				lockedIntent.id,
				lockedAttempt.id,
			);
			const succeededIntent =
				await internalAdapter.updatePaymentIntentStatusIfCurrent(
					lockedIntent.id,
					PAYMENT_SUCCEEDED_SOURCES,
					{
						status: PaymentIntentStatus.SUCCEEDED,
						completed_at: currentTime,
					},
				);
			if (!succeededIntent) {
				throw new ApiError(
					`Payment intent ${lockedIntent.id} could not transition to SUCCEEDED`,
					"PAYMENT_ATTEMPT_NOT_APPLICABLE",
					409,
				);
			}

			const check = foldSettleChecks([
				{ source: "operator_resolve", outcome: "confirmed" },
			]);
			assertConfirmedSettleCheck(check);
			const settled = await settleReceipt(context, {
				check,
				paymentIntent: succeededIntent,
				captured: true,
				requestId: context.requestId ?? `resolve:${rawReceiptId}`,
				receiptId: publicReceiptId,
				attemptId: lockedAttempt.id,
				receiptAllocations: settledAllocations,
			});

			if (internalAdapter.releasePaymentAttemptMatchKeys) {
				const owner = context.paymentRegistry
					?.router()
					.byNetwork(lockedAttempt.network, {
						testClock: Boolean(lockedIntent.test_clock_id),
					});
				const quarantineMs = owner
					? matchKeyQuarantineMs(owner.network)
					: MATCH_KEY_QUARANTINE_BUFFER_MS;
				await internalAdapter.releasePaymentAttemptMatchKeys(lockedAttempt.id, {
					released_at: currentTime,
					quarantine_until: new Date(currentTime.getTime() + quarantineMs),
				});
			}

			const receipt = await describePaymentReceipt(
				adapter,
				updatedReceipt,
				lineOptions,
			);
			const intentSucceededEvent = await internalAdapter.createEvent({
				type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
				data: { payment_intent: succeededIntent },
				object_type: "payment_intent",
				object_id: succeededIntent.id,
				api_version: context.version,
				request_id: context.requestId ?? undefined,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_INTENT_SUCCEEDED,
					succeededIntent.id,
				),
			});
			const settledEvent = await internalAdapter.createEvent({
				type: EventsEnum.PAYMENT_RECEIPT_SETTLED,
				data: { payment_receipt: receipt },
				object_type: "payment_receipt",
				object_id: receipt.id,
				api_version: context.version,
				request_id: context.requestId ?? undefined,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_RECEIPT_SETTLED,
					`${rawReceiptId}:SETTLED`,
				),
			});

			await writeAuditLog({
				status: updatedReceipt.status,
				payment_attempt_id: lockedAttempt.id,
				payment_intent_id: succeededIntent.id,
				invoice_id: receipt.invoice_id,
			});

			const settledEvents: EventResponse[] = [];
			if (settled?.kind === "applied") {
				settledEvents.push(settled.paymentEvent);
				if (settled.event) settledEvents.push(settled.event);
				if (settled.excessRefund)
					settledEvents.push(settled.excessRefund.event);
			} else if (settled?.kind === "refunded") {
				settledEvents.push(settled.event);
			}

			return {
				receipt: { ...receipt, resolution },
				events: [intentSucceededEvent, settledEvent, ...settledEvents],
				application: null,
				remainder: null,
			};
		},
		{ requireTransaction: true },
	);
};
