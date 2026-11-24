import { createHash } from "node:crypto";

import { ApiError } from "@senly/errors";
import { redactLogValue } from "@senly/logger";
import {
	PROVIDER_CALLBACK_OUTCOME_EVENTS,
	providerCallbackOutcomeLifecycle,
	type SettledProviderCallbackOutcome,
} from "@senly/machines";
import { ProviderCallbackOutcome } from "@senly/shared";
import { APIError } from "better-call";
import type { Queue } from "bullmq";
import * as z from "zod";

import { createPersistenceApiError } from "@/core/api/error-response";
import {
	NAME_KEYS,
	normalizeRedactionKey,
	PHONE_KEYS,
	REDACTED,
	SECRET_KEYS,
} from "@/core/api/utils/redaction-keys";
import { realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import type { PulledRecoveryOutcome } from "@/core/payments/pull-sweeper";
import type {
	InternalAdapter,
	PaymentContext,
	ProviderCallbackInsert,
	ProviderCallbackPatch,
} from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";

import { DarajaCallbackKind } from "./callback-kind";
import type {
	DarajaCallbackEnvelope,
	ProcessDarajaCallbackResult,
} from "./process";
import { DARAJA_PROVIDER_ID } from "./provider-id";
import { darajaOptions } from "./settings";
import type {
	C2BValidationResponseBody,
	ParsedC2BCallback,
	ParsedPullTransaction,
} from "./types";
import { isAllowedDarajaCallbackIp } from "./utils";

export type CallbackLogContext = {
	internalAdapter: Pick<
		InternalAdapter,
		"createProviderCallback" | "updateProviderCallback"
	>;
	logger?: Pick<PaymentContext["logger"], "warn">;
};

type ReceiptLookupContext = {
	internalAdapter: Pick<
		InternalAdapter,
		"findPaymentReceiptByProviderTransactionId"
	>;
	logger?: Pick<PaymentContext["logger"], "warn">;
};

export type CallbackLog = { id: string | null; startedAt: number };

export type CallbackLogOutcome = {
	outcome: ProviderCallbackOutcome;
	outcome_code?: string | null;
	kind?: DarajaCallbackKind;
	result_code?: string | number | null;
	provider_reference?: string | null;
	receipt_number?: string | null;
	amount?: number | null;
	payment_intent_id?: string | null;
	refund_id?: string | null;
	payment_receipt_id?: string | null;
	provider_event_record_id?: string | null;
};

export type SettledCallbackLogOutcome = CallbackLogOutcome & {
	outcome: SettledProviderCallbackOutcome;
};

export type CallbackLogClose = CallbackLogOutcome & {
	http_status: number;
	response_body?: unknown;
	dropBody?: boolean;
};

// SAFETY: the entries are built from PROVIDER_CALLBACK_OUTCOME_EVENTS, which has one key per settled outcome.
const SETTLE_SOURCES = Object.fromEntries(
	Object.entries(PROVIDER_CALLBACK_OUTCOME_EVENTS).map(([outcome, event]) => [
		outcome,
		providerCallbackOutcomeLifecycle.sources(event),
	]),
) as Record<SettledProviderCallbackOutcome, ProviderCallbackOutcome[]>;

export const PULLED_RECOVERY_OUTCOMES: Readonly<
	Record<PulledRecoveryOutcome, SettledProviderCallbackOutcome>
> = {
	recovered: ProviderCallbackOutcome.PROCESSED,
	duplicate: ProviderCallbackOutcome.DUPLICATE,
	unmatched: ProviderCallbackOutcome.UNMATCHED,
};

const MAX_STORED_BODY_BYTES = 65_536;
const MAX_HEADER_VALUE_LENGTH = 512;
const STORED_HEADERS = ["content-type", "content-length", "user-agent"];
const utf8 = new TextEncoder();

const STORED_BODY_REDACTION = {
	keys: [...SECRET_KEYS, ...NAME_KEYS],
	redactValuePatterns: false,
	redactPhoneNumbers: false,
	includeRawPayloads: true,
};

const PHONE_PATTERN = /^\+?\d{9,15}$/;

// STRUCTURAL: Daraja sends phone values as numbers or strings depending on the API.
const maskPhone = (value: unknown): unknown => {
	if (value === null || value === undefined || value === "") return value;
	const text = String(value).trim();
	return PHONE_PATTERN.test(text) ? `****${text.slice(-3)}` : REDACTED;
};

// STRUCTURAL: name/value pairs come straight from the callback body before any decoder runs.
const redactLabelledValue = (label: unknown, value: unknown): unknown => {
	if (typeof label !== "string") return undefined;
	const key = normalizeRedactionKey(label);
	if (PHONE_KEYS.has(key)) return maskPhone(value);
	if (NAME_KEYS.has(key)) return REDACTED;
	return undefined;
};

// STRUCTURAL: walks whatever Safaricom posted, including bodies no decoder accepts.
const maskDarajaFields = (value: unknown, depth: number): unknown => {
	if (depth > 32) return REDACTED;
	if (Array.isArray(value)) {
		return value.map((item) => maskDarajaFields(item, depth + 1));
	}
	if (!value || typeof value !== "object") return value;

	const record = value as Record<string, unknown>;
	const masked: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(record)) {
		const normalized = normalizeRedactionKey(key);
		masked[key] = PHONE_KEYS.has(normalized)
			? maskPhone(entry)
			: NAME_KEYS.has(normalized)
				? REDACTED
				: maskDarajaFields(entry, depth + 1);
	}
	if ("Value" in record) {
		const labelled = redactLabelledValue(
			record.Name ?? record.Key,
			record.Value,
		);
		if (labelled !== undefined) masked.Value = labelled;
	}
	return masked;
};

// STRUCTURAL: the stored body is whatever Safaricom posted, redacted in place.
export const redactCallbackBody = (body: unknown): unknown =>
	redactLogValue(maskDarajaFields(body, 0), STORED_BODY_REDACTION);

// STRUCTURAL: the callback routes accept `z.unknown()` bodies and store them before decoding.
const callbackBodyFields = (
	body: unknown,
	storeBody: boolean,
): Pick<
	ProviderCallbackInsert,
	"body" | "body_bytes" | "body_sha256" | "body_truncated"
> => {
	const raw = body === undefined ? undefined : JSON.stringify(body);
	const bodyBytes = raw === undefined ? 0 : utf8.encode(raw).byteLength;
	if (!storeBody || raw === undefined) {
		return {
			body: null,
			body_bytes: bodyBytes,
			body_sha256: null,
			body_truncated: false,
		};
	}

	const redacted = redactCallbackBody(body);
	const serialized = JSON.stringify(redacted) ?? "null";
	const storable = Boolean(redacted) && typeof redacted === "object";
	const truncated = utf8.encode(serialized).byteLength > MAX_STORED_BODY_BYTES;
	return {
		body: storable && !truncated ? redacted : null,
		body_bytes: bodyBytes,
		body_sha256: createHash("sha256").update(serialized).digest("hex"),
		body_truncated: truncated,
	};
};

const storedHeaders = (
	headers: Headers | undefined,
): Record<string, string> => {
	const stored: Record<string, string> = {};
	for (const name of STORED_HEADERS) {
		const value = headers?.get(name);
		if (value) stored[name] = value.slice(0, MAX_HEADER_VALUE_LENGTH);
	}
	return stored;
};

const requestUrl = (request: Request | undefined): URL | null => {
	if (!request?.url) return null;
	try {
		return new URL(request.url);
	} catch {
		return null;
	}
};

const warnLogFailure = (
	context: { logger?: Pick<PaymentContext["logger"], "warn"> },
	operation: string,
	cause: unknown,
	providerCallbackId?: string | null,
) => {
	context.logger?.warn("Daraja callback log write failed", {
		provider: { provider: DARAJA_PROVIDER_ID },
		details: {
			operation,
			providerCallbackId: providerCallbackId ?? null,
		},
		error: {
			name: cause instanceof Error ? cause.name : "Error",
			code: cause instanceof ApiError ? cause.errorCode : null,
		},
	});
};

const capped = (value: string | null | undefined, length: number) =>
	value === undefined
		? undefined
		: value === null
			? null
			: value.slice(0, length);

const physicalId = (id: string | null | undefined) =>
	id === undefined ? undefined : id === null ? null : stripPrefix(id);

const minorUnits = (amount: number | null | undefined) =>
	amount === undefined
		? undefined
		: amount !== null && Number.isFinite(amount)
			? Math.round(amount)
			: null;

const outcomePatch = (fields: CallbackLogOutcome): ProviderCallbackPatch => {
	const settled = fields.outcome !== ProviderCallbackOutcome.RECEIVED;
	const patch: ProviderCallbackPatch = {
		outcome: settled ? fields.outcome : undefined,
		kind: fields.kind,
		outcome_code: capped(fields.outcome_code, 100),
		provider_code:
			fields.result_code === undefined
				? undefined
				: fields.result_code === null
					? null
					: String(fields.result_code).slice(0, 20),
		provider_reference: capped(fields.provider_reference, 255),
		receipt_number: capped(fields.receipt_number, 64),
		amount: minorUnits(fields.amount),
		payment_intent_id: physicalId(fields.payment_intent_id),
		refund_id: physicalId(fields.refund_id),
		payment_receipt_id: physicalId(fields.payment_receipt_id),
		provider_event_record_id: physicalId(fields.provider_event_record_id),
		processed_at: settled ? realClock.now() : undefined,
	};
	return Object.fromEntries(
		Object.entries(patch).filter(([, value]) => value !== undefined),
	) as ProviderCallbackPatch;
};

const insertCallbackRow = async (
	context: CallbackLogContext,
	input: ProviderCallbackInsert,
): Promise<string | null> => {
	try {
		const { id } = await context.internalAdapter.createProviderCallback(input);
		return id;
	} catch (error) {
		warnLogFailure(context, "provider_callback.create", error);
		return null;
	}
};

export const openCallbackLog = async (
	context: CallbackLogContext,
	input: {
		route: string;
		request?: Request;
		kind: DarajaCallbackKind;
		sourceIp: string | null;
		body: unknown;
	},
): Promise<CallbackLog> => {
	const startedAt = realClock.now().getTime();
	try {
		const url = requestUrl(input.request);
		const storeBody =
			input.sourceIp !== null &&
			isAllowedDarajaCallbackIp(
				input.sourceIp,
				darajaOptions().callbackSourceIps,
			);
		const id = await insertCallbackRow(context, {
			route: (url?.pathname ?? input.route).slice(0, 255),
			kind: input.kind,
			source_ip: input.sourceIp?.slice(0, 64) ?? null,
			headers: storedHeaders(input.request?.headers),
			token_present: url?.searchParams.has("t") ?? false,
			...callbackBodyFields(input.body, storeBody),
		});
		return { id, startedAt };
	} catch (error) {
		warnLogFailure(context, "provider_callback.open", error);
		return { id: null, startedAt };
	}
};

export const closeCallbackLog = async (
	context: CallbackLogContext,
	log: CallbackLog | null,
	close: CallbackLogClose,
): Promise<void> => {
	if (!log?.id) return;
	try {
		const { http_status, response_body, dropBody, ...fields } = close;
		const response: ProviderCallbackPatch = {
			http_status,
			response_body: response_body ?? null,
			duration_ms: Math.max(0, realClock.now().getTime() - log.startedAt),
		};
		if (dropBody) {
			response.body = null;
			response.body_sha256 = null;
			response.body_truncated = false;
		}
		const patch = { ...outcomePatch(fields), ...response };
		if (fields.outcome === ProviderCallbackOutcome.RECEIVED) {
			await context.internalAdapter.updateProviderCallback(log.id, patch);
			return;
		}
		const settled = await context.internalAdapter.updateProviderCallback(
			log.id,
			patch,
			{ fromOutcomes: SETTLE_SOURCES[fields.outcome] },
		);
		if (!settled) {
			await context.internalAdapter.updateProviderCallback(log.id, response);
		}
	} catch (error) {
		warnLogFailure(context, "provider_callback.close", error, log.id);
	}
};

export const recordCallbackOutcome = async (
	context: CallbackLogContext,
	providerCallbackId: string | null | undefined,
	outcome: SettledCallbackLogOutcome,
): Promise<void> => {
	if (!providerCallbackId) return;
	try {
		await context.internalAdapter.updateProviderCallback(
			stripPrefix(providerCallbackId),
			outcomePatch(outcome),
			{ fromOutcomes: SETTLE_SOURCES[outcome.outcome] },
		);
	} catch (error) {
		warnLogFailure(
			context,
			"provider_callback.record",
			error,
			providerCallbackId,
		);
	}
};

export const recordStkCallbackCandidate = async (
	context: CallbackLogContext,
	providerCallbackId: string | null | undefined,
	fields: {
		result_code: string | number;
		provider_reference: string;
		receipt_number: string | undefined;
		amount: number | undefined;
	},
): Promise<void> => {
	if (!providerCallbackId) return;
	try {
		await context.internalAdapter.updateProviderCallback(
			stripPrefix(providerCallbackId),
			outcomePatch({
				outcome: ProviderCallbackOutcome.RECEIVED,
				kind: DarajaCallbackKind.STK,
				...fields,
			}),
			{ fromOutcomes: [ProviderCallbackOutcome.RECEIVED] },
		);
	} catch (error) {
		warnLogFailure(
			context,
			"provider_callback.candidate",
			error,
			providerCallbackId,
		);
	}
};

const queuedCallbackSchema = z.object({
	data: z.object({ provider_callback_id: z.string().optional() }),
});

export const recordRepeatedDelivery = async (
	context: CallbackLogContext,
	queue: Pick<Queue, "getJob">,
	jobId: string | undefined,
	providerCallbackId: string | null | undefined,
): Promise<void> => {
	if (!providerCallbackId || !jobId) return;
	try {
		const stored = await queue.getJob(jobId);
		if (!stored) return;
		const parsed = queuedCallbackSchema.safeParse(stored.data);
		if (
			parsed.success &&
			parsed.data.data.provider_callback_id === providerCallbackId
		) {
			return;
		}
		await recordCallbackOutcome(context, providerCallbackId, {
			outcome: ProviderCallbackOutcome.DUPLICATE,
		});
	} catch (error) {
		warnLogFailure(
			context,
			"provider_callback.repeat",
			error,
			providerCallbackId,
		);
	}
};

export const callbackKindForEnvelope = (
	envelope: DarajaCallbackEnvelope,
): DarajaCallbackKind => {
	switch (envelope) {
		case "stk":
			return DarajaCallbackKind.STK;
		case "result":
			return DarajaCallbackKind.TRANSACTION_STATUS;
		case "c2b":
			return DarajaCallbackKind.C2B_VALIDATION;
		case "unknown":
			return DarajaCallbackKind.UNKNOWN;
	}
};

export const callbackErrorClose = (thrown: unknown): CallbackLogClose => {
	const cause =
		thrown instanceof ApiError
			? thrown
			: (createPersistenceApiError(thrown) ?? thrown);
	if (cause instanceof APIError) {
		return {
			outcome: ProviderCallbackOutcome.FAILED,
			outcome_code: String(cause.body?.code ?? cause.status),
			http_status: cause.statusCode,
		};
	}
	if (!(cause instanceof ApiError)) {
		return {
			outcome: ProviderCallbackOutcome.FAILED,
			outcome_code: "internal_error",
			http_status: 500,
		};
	}
	const status = Number(cause.statusCode);
	return {
		outcome:
			status === 403
				? ProviderCallbackOutcome.REFUSED
				: ProviderCallbackOutcome.FAILED,
		outcome_code: cause.errorCode,
		http_status: Number.isFinite(status) ? status : 500,
		dropBody: cause.errorCode === "DARAJA_CALLBACK_TOKEN_INVALID",
	};
};

export const c2bValidationOutcome = (
	callback: Pick<ParsedC2BCallback, "transaction_id" | "transaction_amount">,
	response: Pick<C2BValidationResponseBody, "ResultCode">,
): CallbackLogOutcome => {
	const accepted = String(response.ResultCode) === "0";
	return {
		kind: DarajaCallbackKind.C2B_VALIDATION,
		outcome: accepted
			? ProviderCallbackOutcome.PROCESSED
			: ProviderCallbackOutcome.REFUSED,
		outcome_code: accepted ? null : response.ResultCode,
		result_code: response.ResultCode,
		provider_reference: callback.transaction_id,
		amount: callback.transaction_amount,
	};
};

export const darajaCallbackOutcome = (
	result: ProcessDarajaCallbackResult,
): CallbackLogOutcome => {
	switch (result.kind) {
		case "stk": {
			const fields = {
				kind: DarajaCallbackKind.STK,
				result_code: result.callback.result_code,
				provider_reference: result.callback.checkout_request_id,
				receipt_number: result.callback.provider_receipt_number,
				amount: result.callback.amount,
				payment_intent_id: result.payment_intent_id,
			};
			if (result.matched) {
				return { ...fields, outcome: ProviderCallbackOutcome.RECEIVED };
			}
			return result.rejection
				? {
						...fields,
						outcome: ProviderCallbackOutcome.UNMATCHED,
						outcome_code: result.rejection,
					}
				: {
						...fields,
						outcome: ProviderCallbackOutcome.DROPPED,
						outcome_code: "queue_unavailable",
					};
		}
		case "reversal":
			return {
				kind: DarajaCallbackKind.REVERSAL,
				outcome: ProviderCallbackOutcome.RECEIVED,
				result_code: result.result.result_code,
				provider_reference: result.result.originator_conversation_id,
				receipt_number:
					result.result.receipt_no ?? result.result.transaction_id,
				amount: result.result.amount,
				refund_id: result.refund_id,
			};
		case "transaction_status": {
			const fields = {
				kind: DarajaCallbackKind.TRANSACTION_STATUS,
				result_code: result.result.result_code,
				provider_reference: result.result.originator_conversation_id,
				receipt_number:
					result.result.receipt_no ?? result.result.transaction_id,
				amount: result.result.amount,
				refund_id: result.refund_id,
				provider_event_record_id: result.provider_event_record_id,
			};
			if (result.rejection === "unknown_originator_conversation") {
				return {
					...fields,
					outcome: ProviderCallbackOutcome.UNMATCHED,
					outcome_code: result.rejection,
				};
			}
			if (result.rejection) {
				return {
					...fields,
					outcome: ProviderCallbackOutcome.REFUSED,
					outcome_code: result.rejection,
				};
			}
			if (result.duplicate) {
				return { ...fields, outcome: ProviderCallbackOutcome.DUPLICATE };
			}
			if (result.refund_result_queued || result.payout_result_queued) {
				return { ...fields, outcome: ProviderCallbackOutcome.RECEIVED };
			}
			return {
				...fields,
				outcome: result.matched
					? ProviderCallbackOutcome.PROCESSED
					: ProviderCallbackOutcome.UNMATCHED,
			};
		}
		case "c2b":
			return c2bValidationOutcome(result.callback, result.validation_response);
		case "c2b_confirmation":
			return {
				kind: DarajaCallbackKind.C2B_CONFIRMATION,
				outcome: result.duplicate
					? ProviderCallbackOutcome.DUPLICATE
					: result.matched
						? ProviderCallbackOutcome.PROCESSED
						: ProviderCallbackOutcome.UNMATCHED,
				provider_reference: result.callback.transaction_id,
				receipt_number: result.callback.transaction_id,
				amount: result.callback.transaction_amount,
				payment_intent_id: result.payment_intent_id,
				payment_receipt_id: result.receipt_id,
			};
		case "transaction_status_timeout": {
			const originator = result.timeout.OriginatorConversationID;
			return {
				kind: DarajaCallbackKind.TRANSACTION_STATUS_TIMEOUT,
				outcome: ProviderCallbackOutcome.UNMATCHED,
				provider_reference: typeof originator === "string" ? originator : null,
			};
		}
		case "b2c_result": {
			const fields = {
				kind: DarajaCallbackKind.B2C_RESULT,
				result_code: result.result.result_code,
				provider_reference: result.result.originator_conversation_id,
				receipt_number: result.result.transaction_receipt,
				amount: result.result.amount,
			};
			if (result.rejection) {
				return {
					...fields,
					outcome: ProviderCallbackOutcome.UNMATCHED,
					outcome_code: result.rejection,
				};
			}
			return result.interim
				? {
						...fields,
						outcome: ProviderCallbackOutcome.INTERIM_RESULT,
						outcome_code: `result_type_${result.result.result_type}`,
					}
				: { ...fields, outcome: ProviderCallbackOutcome.PROCESSED };
		}
		case "b2c_timeout":
			return {
				kind: DarajaCallbackKind.B2C_RESULT,
				outcome: ProviderCallbackOutcome.PROCESSED,
				outcome_code: "timeout",
				provider_reference: result.originator_conversation_id,
			};
		case "account_balance_result": {
			const fields = {
				kind: DarajaCallbackKind.ACCOUNT_BALANCE_RESULT,
				result_code: result.result.result_code,
				provider_reference: result.result.originator_conversation_id,
			};
			if (result.rejection) {
				return {
					...fields,
					outcome: ProviderCallbackOutcome.UNMATCHED,
					outcome_code: result.rejection,
				};
			}
			return result.interim
				? {
						...fields,
						outcome: ProviderCallbackOutcome.INTERIM_RESULT,
						outcome_code: `result_type_${result.result.result_type}`,
					}
				: { ...fields, outcome: ProviderCallbackOutcome.PROCESSED };
		}
		case "account_balance_timeout":
			return {
				kind: DarajaCallbackKind.ACCOUNT_BALANCE_RESULT,
				outcome: ProviderCallbackOutcome.PROCESSED,
				outcome_code: "timeout",
				provider_reference: result.originator_conversation_id,
			};
		case "interim_result":
			return {
				kind: result.refund_id
					? DarajaCallbackKind.REVERSAL
					: DarajaCallbackKind.TRANSACTION_STATUS,
				outcome: ProviderCallbackOutcome.INTERIM_RESULT,
				outcome_code: `result_type_${result.result.result_type}`,
				result_code: result.result.result_code,
				provider_reference: result.result.originator_conversation_id,
				receipt_number:
					result.result.receipt_no ?? result.result.transaction_id,
				refund_id: result.refund_id,
			};
	}
};

export const c2bReceiptLinks = async (
	context: ReceiptLookupContext,
	transactionId: string,
): Promise<
	Pick<CallbackLogOutcome, "payment_receipt_id" | "payment_intent_id">
> => {
	try {
		const receipt =
			await context.internalAdapter.findPaymentReceiptByProviderTransactionId(
				DARAJA_PROVIDER_ID,
				transactionId,
			);
		return receipt
			? {
					payment_receipt_id: receipt.id,
					payment_intent_id: receipt.payment_intent_id,
				}
			: {};
	} catch (error) {
		warnLogFailure(context, "provider_callback.receipt_lookup", error);
		return {};
	}
};

export const recordPulledTransaction = async (
	context: CallbackLogContext & ReceiptLookupContext,
	pull: ParsedPullTransaction,
	outcome: Exclude<PulledRecoveryOutcome, "duplicate">,
): Promise<void> => {
	try {
		const id = await insertCallbackRow(context, {
			route: "pull",
			kind: DarajaCallbackKind.PULL,
			source_ip: null,
			headers: {},
			token_present: false,
			...callbackBodyFields(pull, true),
			provider_reference: capped(pull.transaction_id, 255),
			amount: minorUnits(pull.amount),
		});
		if (!id) return;
		await recordCallbackOutcome(context, id, {
			outcome: PULLED_RECOVERY_OUTCOMES[outcome],
			receipt_number: pull.transaction_id,
			...(await c2bReceiptLinks(context, pull.transaction_id)),
		});
	} catch (error) {
		warnLogFailure(context, "provider_callback.pull", error);
	}
};
