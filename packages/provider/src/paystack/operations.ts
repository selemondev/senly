import { ProviderUnavailableError, type RawError } from "@senly/errors";
import type * as z from "zod";

import {
	defineProviderLog,
	type PaymentMoney,
	type QueryInput,
	type QueryResult,
	type StartResult,
} from "../index";
import { defineFailureLog } from "../payments/failure-log";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";
import { type Connection, type PostBody, request } from "./client";
import { apiErrors, source } from "./errors";
import { refundReference, transactionReference } from "./records";

type Operation = keyof PostBody;
type Lookup = QueryResult & { error?: RawError };

const logFailure = defineFailureLog(
	source,
	source.errors.definitions.paystack_outcome_unknown,
);

export function write<O extends Operation>(
	connection: Connection,
	operation: O,
	money: PaymentMoney,
) {
	const log = defineProviderLog({
		action: `paystack.${operation}.send`,
		provider: { provider: connection.key },
		payment: { ...money },
		details: { mode: connection.mode },
	});
	function refuse(providerCode: string) {
		logFailure(log, operation, providerCode);
		return { type: "refused", providerCode } as const;
	}
	function unconfirmed() {
		logFailure(log, operation, "outcome_unknown");
		return { type: "outcome_unknown" } as const;
	}

	async function send<
		Data,
		T extends Extract<StartResult, { type: "started" }>,
	>(
		body: PostBody[O],
		schema: z.ZodType<Data>,
		signal: AbortSignal,
		accept: (data: Data) => T | undefined,
	) {
		const path =
			operation === "collect" ? "/transaction/initialize" : "/refund";
		const response = await request(connection, log, signal, path, schema, body);
		if (response.type === "denied") return refuse(response.code);
		if (response.type === "rejected") {
			return refuse(
				operation === "collect" && response.code === "invalid_email"
					? "invalid_email"
					: "invalid_request",
			);
		}
		if (response.type !== "accepted") return unconfirmed();
		const started = accept(response.data);
		if (!started) return unconfirmed();
		log.info(
			operation === "collect"
				? "Paystack opened checkout."
				: "Paystack accepted the refund.",
			{ outcome: "started" },
		);
		return started;
	}
	return { send, refuse };
}

export function lookup<Data>(
	connection: Connection,
	operation: Operation,
	schema: z.ZodType<Data>,
	verify: (connection: Connection, input: QueryInput, record: Data) => Lookup,
) {
	const { key, mode } = connection;
	const collect = operation === "collect";
	const format = collect ? transactionReference : refundReference;
	const endpoint = collect ? "/transaction/verify/" : "/refund?reference=";
	return async (
		input: QueryInput,
		signal: AbortSignal,
	): Promise<QueryResult> => {
		const { reference, providerReference } = input;
		const log = defineProviderLog({
			action: `paystack.${operation}.query`,
			provider: { provider: key },
			details: { mode },
		});
		let result: Lookup;
		if (
			!format.safeParse(reference).success ||
			(providerReference !== null && providerReference !== reference)
		) {
			result = conflictingEvidence();
		} else {
			const reply = await request(
				connection,
				log,
				signal,
				endpoint + encodeURIComponent(reference),
				schema,
			);
			if (reply.type === "accepted")
				result = verify(connection, input, reply.data);
			else if (reply.type === "invalid") result = incompleteEvidence();
			else if (collect && reply.type === "not_found")
				result = { status: "not_found" };
			else {
				const denied = reply.type === "denied";
				const error = denied
					? apiErrors.PAYSTACK_ACCESS_DENIED
					: apiErrors.PAYSTACK_QUERY_UNAVAILABLE;
				if (denied) log.error(error.message, { outcome: "failed", error });
				else log.warn(error.message, { outcome: "degraded", error });
				throw new ProviderUnavailableError();
			}
		}
		switch (result.status) {
			case "not_found": {
				const error = apiErrors.PAYSTACK_RECORD_NOT_FOUND;
				log.warn(error.message, { outcome: "degraded", error });
				break;
			}
			case "review": {
				const error =
					result.error ??
					(result.reason === "incomplete_evidence"
						? apiErrors.PAYSTACK_INCOMPLETE_EVIDENCE
						: apiErrors.PAYSTACK_CONFLICTING_EVIDENCE);
				log.error(error.message, { outcome: "failed", error });
				return { status: result.status, reason: result.reason };
			}
			case "failed":
				log.set({ payment: { ...result.money, status: result.status } });
				logFailure(log, operation, result.providerCode);
				break;
			case "succeeded":
				log.info(
					collect
						? "Paystack confirmed the payment."
						: "Paystack confirmed the refund.",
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
