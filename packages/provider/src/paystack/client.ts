import * as z from "zod";

import type {
	PaymentMoney,
	ProviderMode,
	QueryInput,
	QueryResult,
} from "../contract";
import { discardResponse } from "../http";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";

export interface Connection {
	readonly mode: ProviderMode;
	readonly account: string;
	readonly headers: HeadersInit;
}

const API_URL = "https://api.paystack.co";

export const currencies = ["NGN", "GHS", "KES", "ZAR", "USD", "XOF"] as const;
export const identifier = z
	.string()
	.regex(/^[1-9][0-9]{0,19}$/)
	.refine((id) => id.length < 20 || id <= "18446744073709551615");
export const refundReference = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const wireAmount = (money: PaymentMoney) =>
	money.currency === "XOF" ? money.amount * 100 : money.amount;

export const minorAmount = (money: PaymentMoney) =>
	money.currency === "XOF" ? money.amount / 100 : money.amount;

export function parsePayload(text: string) {
	try {
		const payload: unknown = JSON.parse(
			text,
			(key, value, context?: { source?: string }) => {
				if (
					(key !== "id" && key !== "integration" && key !== "transaction") ||
					!Number.isInteger(value)
				)
					return value;
				return (
					context?.source ??
					(Number.isSafeInteger(value) ? String(value) : null)
				);
			},
		);
		return payload;
	} catch {
		return null;
	}
}

const validationError = z.object({
	status: z.literal(false),
	type: z.literal("validation_error"),
	code: z.string().min(1),
	message: z.string().optional(),
});

function rejectedRequest(text: string) {
	const error = validationError.safeParse(parsePayload(text));
	return (
		error.success &&
		!/duplicate|already|reference/i.test(
			error.data.code + " " + error.data.message,
		)
	);
}

interface PostRequests {
	"/transaction/initialize": {
		email: string;
		reference: string;
		amount: string;
		currency: PaymentMoney["currency"];
		channels: readonly string[];
		callback_url?: string;
	};
	"/refund": {
		transaction: string;
		reference: string;
		currency: PaymentMoney["currency"];
		amount: number;
	};
}

export function definePost<Path extends keyof PostRequests, Data>(
	path: Path,
	data: z.ZodType<Data>,
) {
	const reply = z.object({ status: z.literal(true), data });
	return async (
		headers: HeadersInit,
		body: PostRequests[Path],
		signal: AbortSignal,
	) => {
		const response = await fetch(API_URL + path, {
			method: "POST",
			headers,
			signal,
			redirect: "error",
			body: JSON.stringify(body),
		});
		if (!response.ok && response.status !== 400)
			await discardResponse(response);
		if (response.status === 401 || response.status === 403)
			return {
				type: "refused",
				providerCode: String(response.status),
			} as const;
		if (response.status === 400 && rejectedRequest(await response.text()))
			return { type: "refused", providerCode: "invalid_request" } as const;
		if (!response.ok) return { type: "outcome_unknown" } as const;
		const parsed = reply.safeParse(parsePayload(await response.text()));
		if (!parsed.success) return { type: "outcome_unknown" } as const;
		return { type: "accepted", data: parsed.data.data } as const;
	};
}

export function defineQuery<Data>(definition: {
	reference: z.ZodType<string>;
	path(encodedReference: string): string;
	response: z.ZodType<Data>;
	unavailable: string;
	notFoundOn404?: boolean;
	resolve(data: Data, input: QueryInput, connection: Connection): QueryResult;
}) {
	return (connection: Connection) =>
		async (input: QueryInput, signal: AbortSignal): Promise<QueryResult> => {
			const { reference, providerReference } = input;
			if (
				!definition.reference.safeParse(reference).success ||
				(providerReference !== null && providerReference !== reference)
			)
				return conflictingEvidence();
			const response = await fetch(
				API_URL + definition.path(encodeURIComponent(reference)),
				{ headers: connection.headers, signal, redirect: "error" },
			);
			if (!response.ok) await discardResponse(response);
			if (definition.notFoundOn404 && response.status === 404)
				return { status: "not_found" };
			if (!response.ok) throw new Error(definition.unavailable);
			const parsed = definition.response.safeParse(
				parsePayload(await response.text()),
			);
			if (!parsed.success) return incompleteEvidence();
			return definition.resolve(parsed.data, input, connection);
		};
}
