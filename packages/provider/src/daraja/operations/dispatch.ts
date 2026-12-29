import {
	ApiError,
	ProviderUnavailableError,
	paymentErrorDefinitionFor,
} from "@senly/errors";
import * as z from "zod";

import {
	type CollectInput,
	defineProviderLog,
	type PayoutInput,
	type QueryInput,
	type QueryResult,
	type RefundInput,
	type SendResult,
	type StartResult,
} from "../../index";
import { defineFailureLog } from "../../payments/failure-log";
import { MPESA_ERROR_DEFINITIONS, MPESA_ERROR_SOURCE } from "../errors";
import { apiErrors } from "../errors/api";
import type { Connection } from "../http/connection";
import { throwCollectionError } from "../http/endpoint";

type Inputs = {
	collect: CollectInput;
	refund: RefundInput;
	payout: PayoutInput;
};
type Results = {
	collect: SendResult;
	refund: StartResult;
	payout: StartResult;
};
type Operation = keyof Inputs;

const failures = {
	collect: defineFailureLog(
		MPESA_ERROR_SOURCE,
		MPESA_ERROR_DEFINITIONS.provider_outcome_unknown,
	),
	refund: defineFailureLog(
		MPESA_ERROR_SOURCE,
		paymentErrorDefinitionFor("reversal_outcome_unknown", MPESA_ERROR_SOURCE),
	),
	payout: defineFailureLog(
		MPESA_ERROR_SOURCE,
		paymentErrorDefinitionFor("payout_outcome_unknown", MPESA_ERROR_SOURCE),
	),
};

const rejectedPrompt = z.enum([
	"invalid_credentials",
	"invalid_phone_number",
	"invalid_request_payload",
	"missing_parameter",
	"invalid_amount",
	"transaction_in_progress",
]);

const knownCode = z
	.string()
	.refine((code) => MPESA_ERROR_SOURCE.errors.codes.collect.has(code));

function classify(
	connection: Connection,
	operation: Operation,
	cause: unknown,
) {
	const failure = connection.sendFailure(cause);
	if (
		failure.type === "not_sent" ||
		operation !== "collect" ||
		!(cause instanceof ApiError)
	)
		return failure;
	const code = knownCode.safeParse(cause.context?.provider_code).data;
	if (
		cause.statusCode >= 400 &&
		cause.statusCode < 500 &&
		code &&
		rejectedPrompt.safeParse(cause.errorCode).success
	)
		return { type: "refused", providerCode: code } as const;
	return failure;
}

export function send<O extends Operation>(
	connection: Connection,
	operation: O,
	start: (input: Inputs[O], signal: AbortSignal) => Promise<Results[O]>,
) {
	return async (input: Inputs[O], signal: AbortSignal) => {
		const log = defineProviderLog({
			action: `daraja.${operation}.send`,
			provider: { provider: connection.key },
			details: { mode: connection.mode },
			payment: { ...input.money },
		});
		const result = await start(input, signal).catch((cause) =>
			classify(connection, operation, cause),
		);
		switch (result.type) {
			case "started":
				log.info("Daraja accepted the request for processing.", {
					outcome: "started",
				});
				break;
			case "not_sent":
				log.warn("The request did not reach Daraja.", { outcome: "failed" });
				break;
			case "refused":
				failures[operation](log, operation, result.providerCode);
				break;
			case "outcome_unknown":
				failures[operation](log, operation, result.type);
				break;
		}
		return result;
	};
}

export async function lookup<T>(
	log: ReturnType<typeof defineProviderLog>,
	signal: AbortSignal,
	read: () => Promise<T>,
): Promise<T> {
	signal.throwIfAborted();
	try {
		const result = await read();
		signal.throwIfAborted();
		return result;
	} catch (cause) {
		signal.throwIfAborted();
		const failure = cause instanceof ApiError ? cause : undefined;
		const code = failure?.errorCode ?? "provider_unavailable";
		const error =
			code === apiErrors.invalidResponse.code
				? apiErrors.invalidResponse
				: paymentErrorDefinitionFor(code, MPESA_ERROR_SOURCE);
		const providerCode = knownCode.safeParse(
			failure?.context?.provider_code,
		).data;
		log.warn(error.message, {
			outcome: "degraded",
			error: { code: error.code, statusCode: error.statusCode },
			details: { providerCode, action: error.action, retry: error.agent.retry },
		});
		if (providerCode && failure)
			throwCollectionError(providerCode, failure.statusCode);
		throw new ProviderUnavailableError();
	}
}

export function query(
	connection: Connection,
	operation: Operation,
	verify: (input: QueryInput, signal: AbortSignal) => Promise<QueryResult>,
) {
	return async (input: QueryInput, signal: AbortSignal) => {
		const log = defineProviderLog({
			action: `daraja.${operation}.query`,
			provider: { provider: connection.key },
			details: { mode: connection.mode },
		});
		const result = await lookup(log, signal, () => verify(input, signal));
		switch (result.status) {
			case "failed":
				log.set({ payment: { ...result.money, status: result.status } });
				failures[operation](log, operation, result.providerCode);
				break;
			case "succeeded":
				log.info("Daraja confirmed the transaction.", {
					outcome: "success",
					payment: { ...result.money, status: result.status },
					provider: {
						provider: connection.key,
						providerTransactionId: result.transactionId,
					},
				});
				break;
			case "confirmed_without_receipt":
				log.warn("Daraja confirmed the prompt. Wait for the M-PESA receipt.", {
					outcome: "degraded",
				});
				break;
			case "review":
				log.error("Check the original M-PESA transaction before settlement.", {
					outcome: "failed",
					error: { code: result.reason },
				});
		}
		return result;
	};
}
