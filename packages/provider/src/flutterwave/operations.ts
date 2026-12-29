import { ProviderUnavailableError } from "@senly/errors";
import type * as z from "zod";

import {
	defineProviderLog,
	type PaymentMoney,
	type QueryResult,
	type RefundQueryInput,
	type StartResult,
} from "../index";
import { defineFailureLog } from "../payments/failure-log";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";
import {
	type Connection,
	type Log,
	type Operation,
	type Post,
	request,
} from "./client";
import { apiErrors, source } from "./errors";
import { identifier, reference } from "./records";

const logFailure = defineFailureLog(
	source,
	source.errors.definitions.flutterwave_outcome_unknown,
);

export function write<O extends Operation>(
	connection: Connection,
	operation: O,
	money: PaymentMoney,
	signal: AbortSignal,
) {
	const log = defineProviderLog({
		action: `flutterwave.${operation}.send`,
		provider: { provider: connection.key },
		payment: { ...money },
		details: { mode: connection.mode },
	});
	function refuse(providerCode: string) {
		logFailure(log, operation, providerCode);
		return { type: "refused", providerCode } as const;
	}

	async function send<T, R extends Extract<StartResult, { type: "started" }>>(
		path: Post[O]["path"],
		body: Post[O]["body"],
		schema: z.ZodType<T>,
		accept: (data: T) => R | undefined,
	) {
		if (signal.aborted)
			return { type: "not_sent", reason: "request_not_sent" } as const;
		const result = await request(connection, log, signal, path, schema, body);
		if (result.type === "denied") return refuse("credentials");
		if (result.type === "refused") return refuse(result.providerCode);
		const started = result.type === "accepted" && accept(result.data);
		if (!started) {
			logFailure(log, operation, "outcome_unknown");
			return { type: "outcome_unknown" } as const;
		}
		log.info(
			operation === "collect"
				? "Flutterwave opened checkout."
				: "Flutterwave accepted the refund.",
			{ outcome: "started" },
		);
		return started;
	}
	return { log, refuse, send };
}

export function unavailable(
	log: Log,
	type: Exclude<Awaited<ReturnType<typeof request>>["type"], "accepted">,
): QueryResult {
	if (type === "not_found") return { status: "not_found" };
	if (type === "invalid") return incompleteEvidence();
	const error =
		type === "denied"
			? apiErrors.FLUTTERWAVE_ACCESS_DENIED
			: apiErrors.FLUTTERWAVE_QUERY_UNAVAILABLE;
	log.warn(error.message, { outcome: "degraded", error });
	throw new ProviderUnavailableError();
}

export function query(
	connection: Connection,
	operation: Operation,
	verify: (
		log: Log,
		input: RefundQueryInput,
		signal: AbortSignal,
	) => Promise<QueryResult>,
) {
	return async (
		input: RefundQueryInput,
		signal: AbortSignal,
	): Promise<QueryResult> => {
		const log = defineProviderLog({
			action: `flutterwave.${operation}.query`,
			provider: { provider: connection.key },
			details: { mode: connection.mode },
		});
		const { evidence = [] } = input;
		const result =
			reference.safeParse(input.reference).success &&
			evidence.every(
				(id) => id === evidence[0] && identifier.safeParse(id).success,
			)
				? await verify(log, input, signal)
				: conflictingEvidence();
		switch (result.status) {
			case "review": {
				const error =
					result.reason === "incomplete_evidence"
						? apiErrors.FLUTTERWAVE_INCOMPLETE_EVIDENCE
						: apiErrors.FLUTTERWAVE_CONFLICTING_EVIDENCE;
				log.error(error.message, { outcome: "failed", error });
				break;
			}
			case "not_found": {
				const error = apiErrors.FLUTTERWAVE_RECORD_NOT_FOUND;
				log.warn(error.message, { outcome: "degraded", error });
				break;
			}
			case "failed":
				log.set({ payment: { ...result.money, status: result.status } });
				logFailure(log, operation, result.providerCode);
				break;
			case "succeeded":
				log.info(
					operation === "collect"
						? "Flutterwave confirmed the payment."
						: "Flutterwave confirmed the refund.",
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
