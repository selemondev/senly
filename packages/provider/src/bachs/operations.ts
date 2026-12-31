import { ProviderUnavailableError } from "@senly/errors";
import type * as z from "zod";

import {
	defineProviderLog,
	type OperationInput,
	type QueryResult,
	type QueryInput,
	type StartResult,
} from "../index";
import { defineFailureLog } from "../payments/failure-log";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";
import {
	type Connection,
	type Log,
	type Operation,
	type PostBody,
	post,
} from "./client";
import { apiErrors, bachsErrors, source } from "./errors";
import { checkoutId, reference, refundId } from "./records";

const logFailure = defineFailureLog(
	source,
	bachsErrors.definitions.bachs_outcome_unknown,
);

export function write<O extends Operation>(
	connection: Connection,
	operation: O,
	input: OperationInput,
	signal: AbortSignal,
) {
	const log = defineProviderLog({
		action: `bachs.${operation}.send`,
		provider: { provider: connection.key },
		payment: { ...input.money },
		details: { mode: connection.mode },
	});
	const idempotencyKey = connection.requestKey(operation, input.idempotencyKey);

	function refuse(providerCode: string) {
		logFailure(log, operation, providerCode);
		return { type: "refused", providerCode } as const;
	}

	function notSent() {
		const error =
			operation === "refund"
				? apiErrors.BACHS_REFUND_NOT_SENT
				: apiErrors.BACHS_ACCOUNT_UNAVAILABLE;
		log.warn(error.message, { outcome: "degraded", error });
		return { type: "not_sent", reason: "request_not_sent" } as const;
	}

	async function send<T, R extends Extract<StartResult, { type: "started" }>>(
		body: PostBody[O],
		schema: z.ZodType<T>,
		accept: (data: T) => R | undefined,
	) {
		if (signal.aborted) return notSent();
		const response = await post(connection, log, signal, schema, {
			operation,
			idempotencyKey,
			body,
		});
		if (response.type === "refused") return refuse(response.providerCode);
		const started = response.type === "accepted" && accept(response.data);
		if (!started) {
			logFailure(log, operation, "outcome_unknown");
			return { type: "outcome_unknown" } as const;
		}
		log.info(
			operation === "collect"
				? "Bachs opened checkout."
				: "Bachs accepted the refund.",
			{
				outcome: "started",
			},
		);
		return started;
	}
	return { log, idempotencyKey, send, refuse, notSent };
}

export function unavailable(
	log: Log,
	type: "invalid" | "not_found" | "denied" | "unavailable" | "refused",
): QueryResult {
	if (type === "invalid") return incompleteEvidence();
	if (type === "not_found") {
		const error = apiErrors.BACHS_RECORD_NOT_FOUND;
		log.warn(error.message, { outcome: "degraded", error });
		return { status: "not_found" };
	}
	const error =
		type === "denied"
			? apiErrors.BACHS_ACCESS_DENIED
			: apiErrors.BACHS_QUERY_UNAVAILABLE;
	log.warn(error.message, { outcome: "degraded", error });
	throw new ProviderUnavailableError();
}

export function query<Input extends QueryInput>(
	connection: Connection,
	operation: Operation,
	verify: (log: Log, input: Input, signal: AbortSignal) => Promise<QueryResult>,
) {
	const identifier = operation === "collect" ? checkoutId : refundId;
	return async (input: Input, signal: AbortSignal): Promise<QueryResult> => {
		const { providerReference, evidence = [] } = input;
		const id = providerReference ?? evidence[0] ?? null;
		const log = defineProviderLog({
			action: `bachs.${operation}.query`,
			provider: { provider: connection.key },
			details: { mode: connection.mode },
		});
		const result =
			(id === null || identifier.safeParse(id).success) &&
			reference.safeParse(input.reference).success &&
			evidence.every((value) => value === id)
				? await verify(log, { ...input, providerReference: id }, signal)
				: conflictingEvidence();

		switch (result.status) {
			case "review": {
				const error =
					result.reason === "incomplete_evidence"
						? apiErrors.BACHS_INCOMPLETE_EVIDENCE
						: apiErrors.BACHS_CONFLICTING_EVIDENCE;
				log.error(error.message, { outcome: "failed", error });
				break;
			}
			case "failed":
				log.set({ payment: { ...result.money, status: result.status } });
				logFailure(log, operation, result.providerCode);
				break;
			case "succeeded":
				log.info(
					operation === "collect"
						? "Bachs confirmed the payment."
						: "Bachs confirmed the refund.",
					{
						outcome: "success",
						provider: {
							provider: connection.key,
							providerTransactionId: result.transactionId,
						},
						payment: { ...result.money, status: result.status },
					},
				);
		}
		return result;
	};
}
