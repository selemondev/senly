import { providerPaymentError } from "@senly/errors";
import { ERROR_TYPE } from "@senly/errors/types";
import type Stripe from "stripe";

import {
	type CollectInput,
	defineProviderLog,
	type QueryInput,
	type QueryResult,
	type RefundInput,
	type SendResult,
	type StartResult,
} from "../index";
import { digest } from "../payments/binding";
import { conflictingEvidence } from "../payments/lifecycle";
import { type Connection, createRequest } from "./client";
import { apiErrors, source, stripeErrors } from "./errors";
import { reference, refundId } from "./records";

type Input = { collect: CollectInput<"card">; refund: RefundInput };
type Result = { collect: SendResult; refund: StartResult };
type Operation = keyof Input;

interface Write {
	api: Stripe;
	signal: AbortSignal;
	metadata: Stripe.MetadataParam;
	options: Stripe.RequestOptions;
	checkOriginal: ReturnType<typeof createRequest>["checkOriginal"];
}

function failureLog(
	log: ReturnType<typeof defineProviderLog>,
	operation: Operation,
	providerCode: string,
) {
	const unknown = providerCode === "outcome_unknown";
	const error = unknown
		? stripeErrors.definitions.stripe_outcome_unknown
		: providerPaymentError(operation, providerCode, new Date(), source)
				.definition;
	log.set({
		outcome: unknown ? "degraded" : "failed",
		error: {
			code: error.code,
			message: error.message,
			statusCode: error.statusCode,
		},
		details: {
			providerCode,
			action: error.action,
			retry: error.agent.retry,
			needsCustomer: error.agent.needs_customer,
			url: error.url,
		},
	});
	if (unknown || error.type === ERROR_TYPE.AUTHENTICATION)
		log.error(error.message);
	else log.warn(error.message);
}

function refusal({ sdk }: Connection, operation: Operation, cause: unknown) {
	if (!(cause instanceof sdk.errors.StripeError)) return;
	const { statusCode, rawType, code } = cause;
	if (
		(statusCode === 401 || statusCode === 403) &&
		rawType === "invalid_request_error"
	)
		return "credentials";
	if (
		operation === "collect" &&
		statusCode === 402 &&
		rawType === "card_error" &&
		code === "card_declined"
	)
		return "card_declined";
	if (
		operation === "refund" &&
		statusCode === 404 &&
		code === "resource_missing" &&
		rawType === "invalid_request_error"
	)
		return "unavailable";
	if (
		statusCode !== 400 ||
		rawType !== "invalid_request_error" ||
		code === "idempotency_key_in_use" ||
		code === "rate_limit"
	)
		return;
	if (
		operation === "refund" &&
		code &&
		["charge_already_refunded", "charge_disputed", "amount_too_large"].includes(
			code,
		)
	)
		return "unavailable";
	return "invalid_request";
}

export function createSend<O extends Operation>(
	connection: Connection,
	operation: O,
	send: (input: Input[O], write: Write) => Promise<Result[O]>,
) {
	const { key, mode, owner } = connection;
	return async (input: Input[O], signal: AbortSignal): Promise<Result[O]> => {
		const log = defineProviderLog({
			action: `stripe.${operation}.send`,
			provider: { provider: key },
			payment: { ...input.money },
			details: { mode },
		});
		if (!reference.safeParse(input.reference).success) {
			failureLog(log, operation, "invalid_request");
			return { type: "refused", providerCode: "invalid_request" };
		}
		const request = createRequest(connection, operation, log, signal);
		let result: Result[O];
		try {
			result = await send(input, {
				api: request.api,
				signal,
				checkOriginal: request.checkOriginal,
				metadata: { ...owner, senly_reference: input.reference },
				options: {
					idempotencyKey: digest(
						"senly",
						owner.senly_account,
						mode,
						key,
						owner.senly_scope,
						operation,
						input.idempotencyKey,
					),
				},
			});
		} catch (cause) {
			const providerCode = refusal(connection, operation, cause);
			if (providerCode) result = { type: "refused", providerCode };
			else if (!request.submitted) {
				const error =
					operation === "refund"
						? apiErrors.STRIPE_ORIGINAL_PAYMENT_UNAVAILABLE
						: apiErrors.STRIPE_CHECKOUT_NOT_SENT;
				log.warn(error.message, { outcome: "degraded", error });
				return { type: "not_sent", reason: "request_not_sent" };
			} else result = { type: "outcome_unknown" };
		}
		switch (result.type) {
			case "started":
				log.info(
					operation === "collect"
						? "Stripe opened Checkout."
						: "Stripe accepted the refund.",
					{ outcome: "started" },
				);
				break;
			case "refused":
				failureLog(log, operation, result.providerCode);
				break;
			case "outcome_unknown":
				failureLog(log, operation, "outcome_unknown");
		}
		return result;
	};
}

export function createQuery(
	connection: Connection,
	operation: Operation,
	verify: (api: Stripe, id: string, reference: string) => Promise<QueryResult>,
) {
	const { key, mode, sdk, records } = connection;
	const identifier = operation === "collect" ? records.sessionId : refundId;
	return async (
		input: QueryInput,
		signal: AbortSignal,
	): Promise<QueryResult> => {
		const { providerReference, evidence = [] } = input;
		const id = providerReference ?? evidence[0];
		if (id === undefined) return { status: "pending" };
		const log = defineProviderLog({
			action: `stripe.${operation}.query`,
			provider: { provider: key },
			details: { mode },
		});
		let result: QueryResult;
		try {
			if (
				!identifier.safeParse(id).success ||
				evidence.some((value) => value !== id)
			)
				result = conflictingEvidence();
			else {
				const { api } = createRequest(connection, "read", log, signal);
				result = await verify(api, id, input.reference);
			}
		} catch (cause) {
			signal.throwIfAborted();
			if (
				cause instanceof sdk.errors.StripeInvalidRequestError &&
				cause.statusCode === 404 &&
				cause.code === "resource_missing"
			) {
				log.warn("Stripe could not find this record.", {
					outcome: "failed",
					error: { code: "resource_missing", statusCode: 404 },
				});
				return { status: "not_found" };
			}
			const error = apiErrors.STRIPE_QUERY_UNAVAILABLE;
			log.warn(error.message, { outcome: "degraded", error });
			throw new Error(error.message);
		}

		switch (result.status) {
			case "review": {
				const error =
					result.reason === "incomplete_evidence"
						? apiErrors.STRIPE_INCOMPLETE_EVIDENCE
						: apiErrors.STRIPE_CONFLICTING_EVIDENCE;
				log.error(error.message, { outcome: "failed", error });
				break;
			}
			case "failed":
				log.set({ payment: { ...result.money, status: result.status } });
				failureLog(log, operation, result.providerCode);
				break;
			case "succeeded":
				log.info(
					operation === "collect"
						? "Stripe confirmed the card capture."
						: "Stripe confirmed the refund.",
					{
						outcome: "success",
						provider: {
							provider: key,
							providerTransactionId: result.transactionId,
						},
						payment: { ...result.money, status: result.status },
					},
				);
		}
		return result;
	};
}
