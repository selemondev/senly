import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

import * as z from "zod";

import type { CallbackRequest, QueryInput, QueryResult } from "../../index";
import {
	isAllowedDarajaCallbackIp,
	signCallbackToken,
	verifyCallbackToken,
} from "../protocol";

export function createEvidence<T extends { type: string }>(
	{
		secret,
		scope,
		sourceIps,
	}: { secret: string; scope: string; sourceIps: readonly string[] },
	namespace:
		| "daraja-stk-v1"
		| "daraja-reversal-v1"
		| "daraja-payout-v1"
		| "daraja-balance-v1",
	schema: z.ZodType<T>,
) {
	const digest = (purpose: string, value: string) =>
		createHmac("sha256", secret)
			.update(JSON.stringify([namespace, scope, purpose, value]))
			.digest("base64url");
	const tokenKey = digest("token", "");

	function seal({ type, ...fields }: T) {
		const value = JSON.stringify({ kind: type, ...fields });
		return digest("evidence", value) + "." + value;
	}

	function open(value: string) {
		const index = value.indexOf(".");
		if (index !== 43) return null;
		const payload = value.slice(index + 1);
		const signature = Buffer.from(value.slice(0, index));
		const expected = Buffer.from(digest("evidence", payload));
		if (
			signature.length !== expected.length ||
			!timingSafeEqual(signature, expected)
		)
			return null;
		const { kind, ...fields } = JSON.parse(payload);
		return schema.safeParse({ ...fields, type: kind }).data;
	}

	function reference(request: CallbackRequest) {
		if (
			!request.sourceIp ||
			!isAllowedDarajaCallbackIp(request.sourceIp, sourceIps)
		)
			return null;
		const tokens = request.query.getAll("t");
		if (tokens.length !== 1) return null;
		const encoded = verifyCallbackToken(
			tokens[0],
			tokenKey,
			request.receivedAt,
		);
		return encoded && Buffer.from(encoded, "base64url").toString("utf8");
	}

	return {
		digest,
		seal,
		open,
		reference,
		token(reference: string, now: Date) {
			return signCallbackToken(
				Buffer.from(reference).toString("base64url"),
				tokenKey,
				now,
			);
		},
	};
}

export const kes = z.object({
	amount: z.int().positive(),
	currency: z.literal("KES"),
});
export const outboundIdentity = z.object({
	reference: z.string().min(1),
	providerReference: z.string().min(1),
});
export const conflict = {
	status: "review",
	reason: "conflicting_evidence",
} as const;
export const incomplete = {
	status: "review",
	reason: "incomplete_evidence",
} as const;

type Identity = z.output<typeof outboundIdentity>;
type Accepted = Identity & { type: "accepted"; money: z.output<typeof kes> };
type Result = Identity & { type: "result"; money?: z.output<typeof kes> };

export function defineResultQuery<A extends Accepted, R extends Result>(
	open: (value: string) => A | R | null | undefined,
	resolve: (accepted: A, result: R) => QueryResult,
) {
	return async (check: QueryInput): Promise<QueryResult> => {
		let accepted: A | undefined;
		let result: R | undefined;
		for (const value of new Set(check.evidence)) {
			const data = open(value);
			if (
				!data ||
				data.reference !== check.reference ||
				(check.providerReference !== null &&
					data.providerReference !== check.providerReference)
			)
				return conflict;
			if (data.type === "accepted") {
				if (accepted) return conflict;
				accepted = data;
			} else {
				if (result) return conflict;
				result = data;
			}
		}
		if (!accepted || !result) return { status: "pending" };
		if (
			result.providerReference !== accepted.providerReference ||
			(result.money && result.money.amount !== accepted.money.amount)
		)
			return conflict;
		return resolve(accepted, result);
	};
}
