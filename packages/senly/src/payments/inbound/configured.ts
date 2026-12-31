import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import { ProviderEventRecordStatus } from "@senly/machines";
import type {
	CallbackSource,
	FinalTransfer,
	ReconciliationSource,
	Inbound,
	ProviderRegistry,
	PreparedPayout,
	PreparedRefund,
	PreparedCharge,
} from "@senly/provider";
import { Currency, formatMoney, money } from "@senly/shared";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { fromBaseUnits } from "@/core/payments/asset-amount";
import { chargeEnvelope } from "@/core/payments/attempts/intent-provider-state";
import type { AccountBalanceReport } from "@/core/payments/contract";
import {
	createConfiguredReceipt,
	receiptOwnedElsewhere,
} from "@/core/payments/receipt-identity";
import { checkProviderState } from "@/core/providers/configured";
import {
	enqueueAttemptCheckJob,
	enqueuePayoutCheckJob,
	enqueueReceiptVerifyJob,
	enqueueRefundCheckJob,
} from "@/core/queue/queues/jobs";
import {
	CALLBACK_INTAKE_JOB,
	MAX_WAITING_INTAKE_JOBS,
} from "@/core/runtime/intake";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import type {
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { CallbackIntakeJobData } from "@/core/types/queues.interface";
import { getCallbackSourceIp } from "@/core/utils/request-ip";

import {
	assertInboundSourceNotBlocked,
	inboundSource,
	recordInboundFailure,
} from "./failure-limit";
import { readInboundBody } from "./pipeline";

const digest = (value: string) =>
	createHash("sha256").update(value).digest("hex");
const unavailable = () =>
	new Response(null, { status: 503, headers: { "Retry-After": "30" } });

const eventIdentity = z.object({
	source: z.object({
		registration: z.string(),
		providerId: z.string(),
		account: z.string(),
		merchant: z.string(),
		mode: z.enum(["live", "test"]),
		testClock: z.string().nullable(),
	}),
	route: z.string(),
	eventId: z.string().nullable(),
	reference: z.string().nullable(),
	evidence: z.string().nullable(),
	facts: z.array(
		z.object({ kind: z.string(), providerReference: z.string().optional() }),
	),
});
const BALANCE_EVENT = "provider.balance";
const correlation = (id: string, withBalance = false) =>
	(withBalance ? BALANCE_EVENT : "provider.callback") + "." + digest(id);
function hints(
	event: z.infer<typeof eventIdentity>,
	kind: "attempt_hint" | "payout_hint" | "refund_hint" = "attempt_hint",
) {
	return event.facts.flatMap((f) =>
		f.kind === kind && f.providerReference ? [f.providerReference] : [],
	);
}

export async function operationEvidence(
	ctx: PaymentContext,
	charge: PreparedCharge | PreparedPayout | PreparedRefund,
	providerReference: string | null,
) {
	const { binding } = charge;
	const kind =
		binding.operation === "refund"
			? "refund_hint"
			: binding.operation === "payout"
				? "payout_hint"
				: "attempt_hint";
	const keys = [
		charge.reference,
		...(providerReference ? [providerReference] : []),
	].flatMap((id) => [correlation(id), correlation(id, true)]);
	const scopes = eventScopes(ctx, binding);
	const rows = scopes.length
		? await getAdapterOperations(ctx.adapter).findAll(
				"provider_event_records",
				[
					{ field: "provider", value: binding.registration },
					{ field: "provider_account_id", operator: "in", value: scopes },
					{ field: "event_type", operator: "in", value: keys },
					{ field: "status", value: ProviderEventRecordStatus.PROCESSING },
				],
			)
		: [];
	const evidence = new Set<string>();
	const ids: string[] = [];
	for (const row of rows) {
		const payload = openSecret(row.raw_payload, ctx.secret);
		const event = eventIdentity.parse(JSON.parse(payload));
		const { source } = event;
		if (
			digest(payload) !== row.payload_hash ||
			eventScope(source, event.route) !== row.provider_account_id ||
			source.registration !== binding.registration ||
			source.providerId !== binding.providerId ||
			source.account !== binding.account ||
			source.mode !== binding.mode ||
			source.merchant !== binding.merchant ||
			source.testClock !== binding.testClock ||
			event.facts.some((f) => f.kind.endsWith("_hint") && f.kind !== kind) ||
			(event.reference !== null && event.reference !== charge.reference) ||
			(providerReference !== null &&
				hints(event, kind).length > 0 &&
				!hints(event, kind).includes(providerReference)) ||
			(providerReference === null && event.reference !== charge.reference)
		)
			continue;
		if (event.evidence) evidence.add(event.evidence);
		ids.push(row.id);
	}
	return {
		hasEvents: ids.length > 0,
		evidence: [...evidence],
		async processed(intentId?: string) {
			for (const id of ids)
				await ctx.internalAdapter.updateProviderEventRecord(id, {
					payment_intent_id: intentId ?? null,
					status: ProviderEventRecordStatus.PROCESSED,
					processed_at: realClock.now(),
				});
		},
	};
}

const MAX_SEALED_BYTES = 65_535;

function encodeEvent(event: Inbound) {
	const facts = event.facts.map((fact) => {
		const { type, ...fields } = fact;
		if (fact.type !== "transfer") return { kind: type, ...fields };
		const { value, finality } = fact;
		return {
			kind: type,
			...fields,
			value: { ...value, baseUnits: value.baseUnits.toString() },
			finality: finality && {
				reached: finality.reached.toString(),
				target: finality.target.toString(),
			},
		};
	});
	return JSON.stringify({ ...event, facts });
}

const eventScope = (source: CallbackSource, route: string) =>
	digest(
		JSON.stringify([
			source.registration,
			source.providerId,
			source.account,
			source.mode,
			source.merchant,
			source.testClock,
			route,
		]),
	);

const eventScopes = (ctx: PaymentContext, source: CallbackSource) =>
	ctx.paymentRegistry.configured?.callbacks
		.filter(
			(route) =>
				route.registration === source.registration && route.type === "event",
		)
		.map((route) => eventScope(source, route.name)) ?? [];

const balanceFact = z.object({
	kind: z.literal("balance"),
	name: z.string().trim().min(1).optional(),
	account: z.string().min(1),
	asOf: z.iso.datetime(),
	money: z.object({ amount: z.number().int(), currency: z.enum(Currency) }),
});
const balanceEvent = eventIdentity.extend({
	facts: z.array(z.looseObject({ kind: z.string() })).min(1),
});
const BALANCE_WINDOW_MS = 24 * 60 * 60 * 1000;

type BalanceSource = ProviderRegistry["balanceSources"][number];
const BALANCE_REQUEST = "provider.request.balance";
const balanceRequestKey = (
	scope: string,
	reference: string,
	evidence: string,
) => JSON.stringify([scope, reference, evidence]);

export async function recordBalanceRequest(
	ctx: PaymentContext,
	source: BalanceSource,
	reference: string,
	evidence: string,
) {
	if (!source.balanceCallback) return;
	const scope = eventScope(source, source.balanceCallback);
	const payload = balanceRequestKey(scope, reference, evidence);
	await ctx.internalAdapter.createProviderEventRecord({
		provider: source.registration,
		provider_account_id: scope,
		event_type: BALANCE_REQUEST,
		event_id: "request-" + digest(reference),
		raw_payload: sealSecret(payload, ctx.secret, "field-encryption"),
		payload_hash: digest(payload),
		status: ProviderEventRecordStatus.PROCESSED,
		processed_at: realClock.now(),
	});
}

async function balanceRequests(
	ctx: PaymentContext,
	source: BalanceSource,
	now: number,
) {
	if (!source.balanceCallback) return;
	const rows = await getAdapterOperations(ctx.adapter).findAll(
		"provider_event_records",
		[
			{ field: "provider", value: source.registration },
			{
				field: "provider_account_id",
				value: eventScope(source, source.balanceCallback),
			},
			{ field: "event_type", value: BALANCE_REQUEST },
			{ field: "status", value: ProviderEventRecordStatus.PROCESSED },
			{
				field: "created_at",
				operator: "gte",
				value: new Date(now - BALANCE_WINDOW_MS),
			},
		],
	);
	return new Set(
		rows.map((row) => {
			const payload = openSecret(row.raw_payload, ctx.secret);
			if (digest(payload) !== row.payload_hash)
				throw new Error("Balance report integrity check failed.");
			return payload;
		}),
	);
}

export async function readConfiguredBalance(
	ctx: PaymentContext,
	source: BalanceSource,
	filter?: { name: string; currency: Currency; maxAgeMs: number },
): Promise<AccountBalanceReport | null> {
	const scopes = eventScopes(ctx, source);
	if (!scopes?.length) return null;
	const now = realClock.now().getTime();
	const since =
		now - Math.min(BALANCE_WINDOW_MS, filter?.maxAgeMs ?? BALANCE_WINDOW_MS);
	const rows = await getAdapterOperations(ctx.adapter).findAll(
		"provider_event_records",
		[
			{ field: "provider", value: source.registration },
			{ field: "provider_account_id", operator: "in", value: scopes },
			{ field: "event_type", operator: "starts_with", value: BALANCE_EVENT },
			{ field: "created_at", operator: "gte", value: new Date(since) },
		],
	);
	if (!rows.length) return null;
	const requests = await balanceRequests(ctx, source, now);
	const latest = new Map<
		string,
		{
			at: number;
			received: number;
			account: AccountBalanceReport["accounts"][number];
			conflict: boolean;
		}
	>();
	for (const row of rows) {
		const payload = openSecret(row.raw_payload, ctx.secret);
		const event = balanceEvent.parse(JSON.parse(payload));
		if (
			digest(payload) !== row.payload_hash ||
			eventScope(event.source, event.route) !== row.provider_account_id
		)
			throw new Error("Balance report integrity check failed.");
		if (
			event.route === source.balanceCallback &&
			(!event.reference ||
				!event.evidence ||
				!requests?.has(
					balanceRequestKey(
						row.provider_account_id,
						event.reference,
						event.evidence,
					),
				))
		)
			continue;
		if (
			row.status !== ProviderEventRecordStatus.PROCESSED &&
			event.facts.some(
				(fact) => fact.kind === "payout_hint" || fact.kind === "refund_hint",
			)
		)
			continue;
		const received = row.created_at.getTime();
		for (const raw of event.facts) {
			if (raw.kind !== "balance") continue;
			const fact = balanceFact.parse(raw);
			if (fact.account !== source.account)
				throw new Error("Balance report account mismatch.");
			const at = Date.parse(fact.asOf);
			if (at < since || at > received) continue;
			const { amount: available, currency } = fact.money;
			const name = fact.name ?? fact.account;
			if (filter && (name !== filter.name || currency !== filter.currency))
				continue;
			const key = JSON.stringify([name, currency]);
			const current = latest.get(key);
			if (!current || current.at < at)
				latest.set(key, {
					at,
					received,
					account: { name, currency, available },
					conflict: false,
				});
			else if (current.at === at) {
				current.conflict ||= current.account.available !== available;
				current.received = Math.min(received, current.received);
			}
		}
	}
	if (!latest.size) return null;
	const accounts: AccountBalanceReport["accounts"] = [];
	let recorded_at = 0;
	let completed_at = 0;
	for (const entry of latest.values()) {
		if (entry.conflict)
			throw new ApiError(
				"The provider reported conflicting balances for the same time.",
				"ACCOUNT_BALANCE_CONFLICT",
				409,
			);
		accounts.push(entry.account);
		recorded_at = Math.max(recorded_at, entry.received);
		completed_at = Math.max(completed_at, entry.at);
	}
	accounts.sort(
		(a, b) =>
			a.name.localeCompare(b.name) || a.currency.localeCompare(b.currency),
	);
	return { app: source.registration, accounts, recorded_at, completed_at };
}

export async function assertProviderFunding(
	ctx: PaymentContext,
	attempt: PreparedPayout | PreparedRefund,
) {
	const { binding, money: requested } = attempt;
	const { operation } = binding;
	if (operation !== "refund" && operation !== "payout")
		throw new TypeError("Expected an outbound payment.");
	const source = ctx.paymentRegistry.configured?.balanceSources.find(
		(candidate) =>
			candidate.registration === binding.registration &&
			candidate.account === binding.account &&
			candidate.providerId === binding.providerId &&
			candidate.mode === binding.mode &&
			candidate.merchant === binding.merchant &&
			candidate.testClock === binding.testClock,
	);
	const rule = source?.funding?.[operation];
	if (!source || !rule) return;
	const report = await readConfiguredBalance(ctx, source, {
		...rule,
		currency: requested.currency,
	});
	const account = report?.accounts[0];
	if (!report || !account || account.available >= requested.amount) return;
	throw new ApiError(
		`The last reported balance of ${formatMoney(money(account.available, account.currency))} in ${account.name} is below the ${operation} of ${formatMoney(requested)}.`,
		operation === "payout"
			? "PAYOUT_PROVIDER_BALANCE_INSUFFICIENT"
			: "REFUND_PROVIDER_BALANCE_INSUFFICIENT",
		409,
		{
			account: account.name,
			available_amount: account.available,
			balance_read_at: new Date(report.recorded_at).toISOString(),
		},
	);
}

const RECOVERY_EVENT = "provider.reconciliation";

const reconciliationRoute = (network: string) => "reconciliation/" + network;

export const reconciliationId = (source: ReconciliationSource) =>
	eventScope(source, reconciliationRoute(source.network));

const incomingTransfer = z.object({
	origin: z.null().nullish(),
	kind: z.literal("transfer"),
	account: z.string().min(1),
	network: z.string().min(1),
	asset: z.string().min(1),
	receipt: z.string().min(1),
	transactionId: z.string().min(1),
	reference: z.string().min(1).nullable(),
	occurredAt: z.iso.datetime(),
	trust: z.enum(["seen", "final"]),
	value: z.object({
		currency: z.enum(Currency),
		decimals: z.int().min(0).max(38),
		baseUnits: z.string().regex(/^[1-9][0-9]{0,37}$/),
	}),
});

const transferEvent = z.object({ facts: z.tuple([incomingTransfer]) });
const storedTransfer = eventIdentity.extend(transferEvent.shape);
const conflict = { status: "conflicting", reason: "conflicting_confirmations" };
const pendingVerification = z.object({
	status: z.literal("pending"),
	trust: z.enum(["seen", "final"]),
});

async function recordIncomingTransfer(
	ctx: PaymentContext,
	source: CallbackSource,
	transfer: z.infer<typeof incomingTransfer>,
	incoming: { scope: string; eventId: string },
	mode: "callback" | "conflict" | "recovery",
) {
	const provider = source.registration;
	const conflicting = mode === "conflict";
	const { network, account, receipt, asset, reference, occurredAt } = transfer;
	const { currency, decimals, baseUnits } = transfer.value;
	const definition = ctx.paymentRegistry.definitions[provider];
	if (
		!definition ||
		!Object.entries(definition.methods).some(
			([channel, method]) =>
				(method.network ?? channel) === network &&
				method.currencies.includes(currency) &&
				(method.asset ?? currency) === asset,
		) ||
		source.account !== account ||
		ctx.paymentRegistry.networkAccount(provider, network) !== account
	)
		return false;
	const { value, remainder } = fromBaseUnits(BigInt(baseUnits), {
		unit: currency,
		step: 1n,
		decimals,
	});
	if (remainder !== 0n || value.amount <= 0) return false;
	const store = ctx.internalAdapter;
	const paymentReference = reference ?? receipt;
	let saved;
	try {
		saved = await createConfiguredReceipt(ctx, source, {
			network,
			asset_id: asset,
			asset_amount: baseUnits,
			provider_transaction_id: receipt,
			payment_reference: paymentReference,
			amount: value.amount,
			currency,
			provider_transaction_time: occurredAt
				.replace(/[-:T.Z]/g, "")
				.slice(0, 14),
			occurred_at: Math.floor(Date.parse(occurredAt) / 1000),
			payer_phone_number: "",
			payer_is_masked: true,
			status: "NEEDS_REVIEW",
			review_reason: conflicting ? conflict.reason : "unverified",
			raw: {
				incoming,
				transaction: transfer.transactionId,
				verification: conflicting
					? conflict
					: { status: "pending", trust: transfer.trust },
			},
		});
		if (!saved) return true;
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) throw error;
		const stored = await store.findPaymentReceiptByProviderTransactionId(
			provider,
			network,
			receipt,
		);
		if (!stored || stored.account !== account) return false;
		if (
			conflicting ||
			!(
				stored.currency === currency &&
				stored.amount === value.amount &&
				stored.payment_reference === paymentReference &&
				stored.asset_id === asset &&
				stored.asset_amount === baseUnits &&
				stored.raw.transaction === transfer.transactionId &&
				stored.occurred_at === Math.floor(Date.parse(occurredAt) / 1000)
			)
		) {
			await runWithTransaction(
				ctx.adapter,
				async () => {
					const current = await store.lockPaymentReceiptByProviderTransactionId(
						provider,
						network,
						receipt,
					);
					if (
						current?.account !== account ||
						current.status !== "NEEDS_REVIEW" ||
						current.review_reason !== "unverified" ||
						!current.raw.incoming ||
						current.payment_intent_id ||
						current.matched_invoice_id ||
						current.settled_at
					)
						return;
					await store.updatePaymentReceipt(current.id, {
						review_reason: conflict.reason,
						raw: { ...current.raw, verification: conflict },
					});
				},
				{ requireTransaction: true },
			);
			return false;
		}
		if (mode === "recovery" && stored.review_reason === "unverified") {
			const previous = await readIncomingTransfer(ctx, stored);
			if (previous && !previous.reconciled) {
				if (
					previous.transfer.occurredAt.getTime() !== Date.parse(occurredAt) ||
					previous.transfer.value.decimals !== decimals ||
					eventScope(previous.source, reconciliationRoute(network)) !==
						incoming.scope
				)
					throw new Error(
						"The reconciliation proof differs from the stored confirmation.",
					);
				await runWithTransaction(
					ctx.adapter,
					async () => {
						const current =
							await store.lockPaymentReceiptByProviderTransactionId(
								provider,
								network,
								receipt,
							);
						if (!current || !previous.matches(current)) return;
						await store.updatePaymentReceipt(current.id, {
							raw: {
								...current.raw,
								incoming,
								verification: { status: "pending", trust: "final" },
							},
						});
					},
					{ requireTransaction: true },
				);
			}
		}
		saved = stored;
	}
	if (
		mode === "callback" &&
		saved.review_reason === "unverified" &&
		ctx.paymentRegistry.configured?.observations.canVerify(source)
	) {
		if (!ctx.internalQueues)
			throw new Error("Receipt verification queue unavailable.");
		await enqueueReceiptVerifyJob(
			ctx.internalQueues,
			{ receipt_id: saved.id, network, flow: "UNSOLICITED" },
			{ attempts: 6, backoff: { type: "exponential", delay: 10000 } },
		);
	}
	return true;
}

const incomingKey = z.object({ scope: z.string(), eventId: z.string() });

export async function readIncomingTransfer(
	ctx: PaymentContext,
	receipt: PaymentReceiptRecord,
) {
	const key = incomingKey.safeParse(receipt.raw.incoming);
	if (!key.success) return;
	const { scope, eventId } = key.data;
	const row = await ctx.internalAdapter.findProviderEventRecord(
		receipt.provider,
		scope,
		eventId,
	);
	if (!row) return;
	const reconciled = row.event_type === RECOVERY_EVENT;
	if (!reconciled && row.event_type !== "provider.callback") return;
	const payload = openSecret(row.raw_payload, ctx.secret);
	if (digest(payload) !== row.payload_hash) return;
	const {
		source,
		route,
		facts: [fact],
	} = storedTransfer.parse(JSON.parse(payload));
	if (
		source.testClock !== null ||
		source.registration !== receipt.provider ||
		eventScope(source, route) !== scope ||
		(reconciled
			? fact.trust !== "final" ||
				digest(fact.receipt) !== eventId ||
				route !== reconciliationRoute(fact.network) ||
				!ctx.paymentRegistry.configured?.observations.reconciliationSources.some(
					(candidate) => reconciliationId(candidate) === scope,
				)
			: !eventScopes(ctx, source).includes(scope)) ||
		fact.account !== source.account ||
		!fact.reference ||
		ctx.paymentRegistry.networkAccount(source.registration, fact.network) !==
			source.account
	)
		return;
	const { kind: type, ...fields } = fact;
	const baseUnits = BigInt(fact.value.baseUnits);
	const { value, remainder } = fromBaseUnits(baseUnits, {
		unit: fact.value.currency,
		step: 1n,
		decimals: fact.value.decimals,
	});
	if (remainder !== 0n || value.amount <= 0) return;
	const occurredAt = new Date(fact.occurredAt);
	const matches = (current: PaymentReceiptRecord) => {
		const pending = pendingVerification.safeParse(
			current.raw.verification,
		).data;
		if (pending?.trust !== fact.trust) return false;
		const marker = incomingKey.safeParse(current.raw.incoming).data;
		return (
			current.id === receipt.id &&
			marker?.scope === scope &&
			marker.eventId === eventId &&
			current.provider === source.registration &&
			current.status === "NEEDS_REVIEW" &&
			current.review_reason === "unverified" &&
			!current.payment_intent_id &&
			!current.matched_invoice_id &&
			!current.transaction_record_id &&
			!current.settled_at &&
			current.network === fact.network &&
			current.account === source.account &&
			current.provider_transaction_id === fact.receipt &&
			current.payment_reference === fact.reference &&
			current.raw.transaction === fact.transactionId &&
			current.asset_id === fact.asset &&
			current.asset_amount === fact.value.baseUnits &&
			current.amount === value.amount &&
			current.currency === value.currency &&
			current.occurred_at === Math.floor(occurredAt.getTime() / 1000)
		);
	};
	if (!matches(receipt)) return;
	return {
		source,
		reconciled,
		matches,
		transfer: {
			type,
			...fields,
			occurredAt,
			value: { ...fact.value, baseUnits },
		},
	};
}

export async function recordReconciledTransfer(
	ctx: PaymentContext,
	source: ReconciliationSource,
	proof: FinalTransfer,
) {
	if (
		ctx.serving?.status === "intake" ||
		source.testClock !== null ||
		proof.trust !== "final" ||
		proof.network !== source.network ||
		proof.account !== source.account ||
		!proof.reference ||
		proof.origin != null
	)
		throw new Error("Invalid reconciliation source or transfer.");
	const payload = encodeEvent({
		source: eventIdentity.shape.source.parse(source),
		route: reconciliationRoute(source.network),
		eventId: proof.receipt,
		reference: null,
		evidence: null,
		facts: [proof],
	});
	const recorded = await storeEvent(ctx, payload, "recovery");
	const receipt =
		await ctx.internalAdapter.findPaymentReceiptByProviderTransactionId(
			source.registration,
			source.network,
			proof.receipt,
		);
	if (
		!receipt &&
		(await receiptOwnedElsewhere(ctx, source, source.network, proof.receipt))
	)
		return null;
	if (!receipt || receipt.account !== source.account)
		throw new Error("Reconciliation did not persist the expected receipt.");
	if (
		!recorded &&
		receipt.review_reason !== conflict.reason &&
		!receipt.payment_intent_id
	)
		throw new Error("The reported transfer conflicts with a saved receipt.");
	return receipt;
}

async function storeEvent(
	ctx: PaymentContext,
	payload: string,
	mode: "callback" | "recovery" = "callback",
): Promise<boolean> {
	const store = ctx.internalAdapter;
	const event = eventIdentity.parse(JSON.parse(payload));
	const ignored =
		event.facts.length === 0 &&
		event.evidence === null &&
		event.reference === null;
	if (ignored && event.eventId === null) return true;
	const { source, route } = event;
	const payloadHash = digest(payload);
	const scope = eventScope(source, route);
	const eventId = event.eventId === null ? payloadHash : digest(event.eventId);
	const provider = source.registration;
	const payouts = hints(event, "payout_hint");
	const refunds = hints(event, "refund_hint");
	if (
		[refunds, payouts, hints(event)].filter((group) => group.length).length > 1
	)
		throw new Error("Expected one operation per callback.");
	const references = [...new Set([...hints(event), ...payouts, ...refunds])];
	if (references.length > 1)
		throw new Error("Expected one payment per callback.");
	const balance = event.facts.some((f) => f.kind === "balance");
	const onlyBalances =
		balance && event.facts.every((f) => f.kind === "balance");
	const status = ignored
		? ProviderEventRecordStatus.IGNORED
		: onlyBalances
			? ProviderEventRecordStatus.PROCESSED
			: ProviderEventRecordStatus.PROCESSING;
	const key = onlyBalances ? undefined : (event.reference ?? references[0]);
	const sealed = sealSecret(
		payload,
		ctx.secret,
		ctx.serving?.status === "intake" ? "callback-intake" : "field-encryption",
	);
	const size = Buffer.byteLength(sealed);
	if (size > MAX_SEALED_BYTES)
		throw new ApiError(
			"The payment event exceeds the storage limit.",
			"REQUEST_BODY_TOO_LARGE",
			413,
		);
	if (ctx.serving?.status === "intake") {
		const queue = ctx.internalQueues?.callbackIntake;
		if (!queue || (await queue.getWaitingCount()) >= MAX_WAITING_INTAKE_JOBS)
			throw new Error("The callback intake queue is unavailable.");
		const data: CallbackIntakeJobData = {
			kind: "provider_event",
			sealed,
			size,
		};
		await queue.add(CALLBACK_INTAKE_JOB, data);
		return true;
	}
	await checkProviderState(ctx);
	let record;
	try {
		record = await store.createProviderEventRecord({
			provider,
			provider_account_id: scope,
			event_type:
				mode === "recovery"
					? RECOVERY_EVENT
					: key
						? correlation(key, balance)
						: balance
							? BALANCE_EVENT
							: "provider.callback",
			event_id: eventId,
			raw_payload: sealed,
			payload_hash: payloadHash,
			status,
			processed_at:
				status === ProviderEventRecordStatus.PROCESSING
					? null
					: realClock.now(),
		});
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) throw error;
		const existing = await store.findProviderEventRecord(
			provider,
			scope,
			eventId,
		);
		if (!existing) throw error;
		if (existing.payload_hash !== payloadHash) {
			if (
				event.facts.some((f) => f.kind === "transfer") &&
				(existing.event_type === "provider.callback" ||
					existing.event_type === RECOVERY_EVENT)
			) {
				const original = transferEvent.safeParse(
					JSON.parse(openSecret(existing.raw_payload, ctx.secret)),
				).data?.facts[0];
				const next = transferEvent.safeParse(JSON.parse(payload)).data
					?.facts[0];
				if (
					original &&
					next &&
					original.account === next.account &&
					original.network === next.network &&
					original.receipt === next.receipt &&
					(original.transactionId !== next.transactionId ||
						original.reference !== next.reference ||
						original.occurredAt !== next.occurredAt ||
						original.asset !== next.asset ||
						original.value.currency !== next.value.currency ||
						original.value.decimals !== next.value.decimals ||
						original.value.baseUnits !== next.value.baseUnits)
				)
					await recordIncomingTransfer(
						ctx,
						source,
						original,
						{ scope, eventId },
						"conflict",
					);
			}
			return false;
		}
		if (
			existing.status === ProviderEventRecordStatus.PROCESSED ||
			existing.status === ProviderEventRecordStatus.IGNORED
		)
			return true;
		record = existing;
	}
	if (event.facts.some((f) => f.kind === "transfer")) {
		if (
			!(await recordIncomingTransfer(
				ctx,
				source,
				transferEvent.parse(JSON.parse(payload)).facts[0],
				{ scope, eventId },
				mode,
			))
		)
			return false;
		await store.updateProviderEventRecord(record.id, {
			status: ProviderEventRecordStatus.PROCESSED,
			processed_at: realClock.now(),
		});
		return true;
	}
	if (ctx.internalQueues && key) {
		if (refunds.length || (event.reference && !references.length)) {
			const [row] = await getAdapterOperations(ctx.adapter).findMany(
				"refunds",
				[
					{ field: "provider", value: provider },
					{
						field: "status",
						operator: "in",
						value: refunds.length
							? ["PROCESSING", "FAILED", "SUCCEEDED"]
							: ["PROCESSING"],
					},
					{
						field: event.reference ? "reference" : "provider_reference",
						value: key,
					},
				],
				{ limit: 1 },
			);
			if (
				row &&
				(!refunds.length ||
					!row.provider_reference ||
					row.provider_reference === refunds[0])
			) {
				await enqueueRefundCheckJob(
					ctx.internalQueues,
					{
						refund_id: addPrefix("refunds", row.id),
						attempt: 0,
					},
					{ callbackId: eventId },
				);
				return true;
			}
			if (refunds.length) return true;
		}
		if (payouts.length) {
			const rows = await getAdapterOperations(ctx.adapter).findMany(
				"payouts",
				[
					{ field: "provider", value: provider },
					{ field: "status", value: "PROCESSING" },
					{
						field: event.reference
							? "originator_conversation_id"
							: "conversation_id",
						value: key,
					},
				],
				{ limit: 2 },
			);
			const row = rows.length === 1 ? rows[0] : undefined;
			if (row && (!row.conversation_id || row.conversation_id === payouts[0])) {
				await enqueuePayoutCheckJob(ctx.internalQueues, {
					payout_id: addPrefix("payouts", row.id),
					attempt: 0,
				}).catch(() => {
					ctx.logger.warn("The payout sweep will check the saved callback.");
				});
			}
			return true;
		}
		const recordId = record.id;
		const attempt = await runWithTransaction(
			ctx.adapter,
			async () => {
				const db = getAdapterOperations(ctx.adapter);
				const rows = await db.findMany(
					"payment_attempts",
					[
						{ field: "provider", value: provider },
						{ field: "account", value: source.account },
						{
							field: event.reference ? "reference" : "provider_reference",
							value: key,
						},
					],
					{ limit: 2, lock: "update" },
				);
				const row = rows.length === 1 ? rows[0] : undefined;
				if (
					!row ||
					(row.provider_reference &&
						references[0] &&
						row.provider_reference !== references[0])
				)
					return;
				if (
					row.status === "SUCCEEDED_LATE" ||
					(row.receipt_id && row.reconciliation_required_at)
				) {
					await db.updateMany(
						"provider_event_records",
						[
							{ field: "id", value: recordId },
							{ field: "status", value: ProviderEventRecordStatus.PROCESSING },
						],
						{
							status: ProviderEventRecordStatus.IGNORED,
							payment_intent_id: row.payment_intent_id,
							processed_at: realClock.now(),
						},
					);
					return;
				}
				if (
					row.receipt_id ||
					row.payer_removed_at ||
					row.status === "SUCCEEDED"
				)
					return row;
				const raw = chargeEnvelope.loose().safeParse(row.raw).data;
				if (!raw || (!row.provider_reference && !references[0])) return row;
				const now = realClock.now();
				const closed = row.status === "FAILED" || row.status === "SUPERSEDED";
				await db.update("payment_attempts", [{ field: "id", value: row.id }], {
					raw: { ...raw, charge_delivery: randomUUID() },
					next_check_at: now,
					...(closed && { reconciliation_required_at: now }),
				});
				return row;
			},
			{ requireTransaction: true },
		);
		if (attempt) {
			await enqueueAttemptCheckJob(ctx.internalQueues, {
				attempt_id: addPrefix("payment_attempts", attempt.id),
				network: attempt.network,
			}).catch(() => {
				ctx.logger.warn("The payment sweep will check the saved callback.");
			});
		}
	}
	return true;
}

export async function replayConfiguredEvent(
	ctx: PaymentContext,
	sealed: string,
) {
	const payload = openSecret(sealed, ctx.secret, "callback-intake");
	const { source, route } = eventIdentity.parse(JSON.parse(payload));
	const registry = ctx.paymentRegistry.configured;
	if (
		ctx.serving?.status !== "ready" ||
		!registry?.sources.some(
			(current) =>
				current.registration === source.registration &&
				current.providerId === source.providerId &&
				current.account === source.account &&
				current.mode === source.mode &&
				current.testClock === source.testClock &&
				current.merchant === source.merchant,
		) ||
		!registry.callbacks.some(
			(callback) =>
				callback.registration === source.registration &&
				callback.name === route &&
				callback.type === "event",
		)
	)
		throw new Error("The payment provider account or callback has changed.");
	if (!(await storeEvent(ctx, payload)))
		throw new Error("Conflicting payment event.");
}

export function configuredCallbacks(registry: ProviderRegistry) {
	const routes = new Map(
		registry.callbacks.map((route) => [
			route.method + " " + new URL(route.url).pathname,
			route,
		]),
	);
	return async (
		ctx: PaymentContext,
		request: Request,
	): Promise<Response | null> => {
		const url = new URL(request.url);
		const route = routes.get(request.method + " " + url.pathname);
		if (!route || (ctx.serving?.status === "intake" && route.type !== "event"))
			return null;
		const sourceIp = getCallbackSourceIp(request, ctx.options);
		const source = inboundSource(route.registration, sourceIp);
		try {
			await assertInboundSourceNotBlocked(ctx.options, source, null);
			const body = await readInboundBody(request, null);
			const result = await registry.dispatch(
				{
					body,
					method: request.method,
					path: url.pathname,
					headers: request.headers,
					query: url.searchParams,
					sourceIp,
					receivedAt: realClock.now(),
				},
				AbortSignal.any([request.signal, AbortSignal.timeout(30000)]),
			);
			if (result.type === "untrusted")
				await recordInboundFailure(ctx.options, source);
			if (result.type === "validation") await checkProviderState(ctx);
			if (
				result.type === "event" &&
				!(await storeEvent(ctx, encodeEvent(result.event)))
			)
				return new Response(null, { status: 409 });
			return result.response;
		} catch (error) {
			if (
				error instanceof ApiError &&
				(error.statusCode === 413 || error.statusCode === 429)
			) {
				return new Response(null, {
					status: error.statusCode,
					headers: error.headers,
				});
			}
			ctx.logger.warn("Could not accept a payment provider callback.", {
				domain: "provider",
				action: "callback.unavailable",
				outcome: "failed",
				details: { provider: route.registration, route: route.name },
			});
			return unavailable();
		}
	};
}
