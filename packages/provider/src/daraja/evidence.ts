import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

import type * as z from "zod";

import type { CallbackRequest } from "../index";
import {
	isAllowedDarajaCallbackIp,
	signCallbackToken,
	verifyCallbackToken,
} from "./protocol";

export function createEvidence<T extends { type: string }>(
	secret: string,
	scope: string,
	sourceIps: readonly string[],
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
