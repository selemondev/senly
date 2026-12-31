import * as z from "zod";

import { discardResponse } from "../http";
import type {
	CallbackRoutes,
	defineProviderLog,
	PaymentMoney,
	ProviderContext,
} from "../index";
import { digest } from "../payments/binding";
import type { bachsEnv } from "./catalog";
import { bachsErrors } from "./errors";
import type { Channel, corridor } from "./methods";

type Context = ProviderContext<typeof bachsEnv, CallbackRoutes, Channel>;
type Settings = Pick<Context, "config" | "key" | "mode" | "scope" | "channel">;

export function connect({ config, key, mode, scope, channel }: Settings) {
	const account = config.accountId;
	const domain = digest("bachs", account, mode, key, scope);
	return {
		account,
		config,
		key,
		mode,
		channel,
		base:
			mode === "live"
				? "https://api.bachs.io/v1"
				: "https://sandbox-api.bachs.io/v1",
		owns(record: { organization_id?: string; livemode?: boolean }) {
			return (
				(record.organization_id === undefined ||
					record.organization_id === account) &&
				(record.livemode === undefined || record.livemode === (mode === "live"))
			);
		},
		tag(reference: string, money: PaymentMoney, channels: readonly Channel[]) {
			return digest(domain, reference, money.currency, money.amount, channels);
		},
		requestKey(operation: Operation, idempotencyKey: string) {
			return digest(domain, operation, idempotencyKey);
		},
	};
}

export type Connection = ReturnType<typeof connect>;
export type Operation = keyof PostBody;
export type Log = ReturnType<typeof defineProviderLog>;

type Currency = PaymentMoney["currency"];
export interface PostBody {
	collect: {
		reference: string;
		pricing: { price_type: "fixed"; amount: string; currency: Currency };
		billing_currency: Currency;
		metadata: { senly: string; senly_channels: string };
		customer?: { email: string };
		success_url?: string;
		cancel_url?: string;
	} & (
		| {
				payment_method_options: { USD_CARD: { currencies: [Currency] } };
				payment_method_types?: never;
		  }
		| {
				payment_method_types: ReturnType<typeof corridor>[];
				payment_method_options?: never;
		  }
	);
	refund: {
		charge_id: string;
		reference: string;
		amount: string;
		fee_bearer: "org";
		idempotency_key: string;
	};
}

type Write = {
	operation: Operation;
	idempotencyKey: string;
	body: PostBody[Operation];
};

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const rejection = z.object({
	error_code: z.string(),
	detail: z.string(),
	checkout_id: z.never().optional(),
	refund_id: z.never().optional(),
	status: z.never().optional(),
});

function refused(operation: Operation, status: number, value: unknown) {
	const error = rejection.safeParse(value).data;
	if (!error || !bachsErrors.codes[operation].has(error.error_code)) return;
	const code = error.error_code;
	switch (code) {
		case "UNAUTHORIZED":
			return status === 401 ? code : undefined;
		case "FORBIDDEN":
		case "ACCOUNT_CANNOT_MOVE_MONEY":
			return status === 403 ? code : undefined;
		case "NOT_FOUND":
			return status === 404 ? code : undefined;
		case "CHARGE_DISPUTED":
		case "REFUND_FAILED":
			return status === 409 ? code : undefined;
		case "VALIDATION_ERROR":
			return status === 400 || status === 422 ? code : undefined;
		case "VALIDATION_FAILED":
		case "BASE_CURRENCY_NOT_COLLECTIBLE":
		case "BASE_CURRENCY_NOT_ENABLED":
		case "BASE_CURRENCY_NOT_CONVERTIBLE":
			return status === 422 ? code : undefined;
		default:
			return status === 400 && /^[A-Z_]+$/.test(code) ? code : undefined;
	}
}

async function request<T>(
	{ config, base }: Connection,
	log: Log,
	signal: AbortSignal,
	path: string,
	schema: z.ZodType<T>,
	write?: Write,
) {
	const method = write ? "POST" : "GET";
	const start = performance.now();
	log.set({ request: { method, statusCode: null, durationMs: null } });
	try {
		signal.throwIfAborted();
		const response = await fetch(base + path, {
			method,
			headers: {
				Authorization: `Bearer ${config.apiKey}`,
				Accept: "application/json",
				...(write && {
					"Content-Type": "application/json",
					"Idempotency-Key": write.idempotencyKey,
				}),
			},
			body: write && JSON.stringify(write.body),
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
		});
		const { status } = response;
		log.set({
			request: {
				method,
				statusCode: status,
				durationMs: Math.round(performance.now() - start),
			},
		});
		const success = status === (write ? 201 : 200);
		if (
			!success &&
			(!write || status < 400 || status >= 500 || status === 429)
		) {
			await discardResponse(response);
			if (status === 401 || status === 403) return { type: "denied" } as const;
			if (status === 404) return { type: "not_found" } as const;
			return { type: "unavailable" } as const;
		}
		const bytes = await response.arrayBuffer();
		signal.throwIfAborted();
		const payload: unknown = JSON.parse(decoder.decode(bytes));
		if (write && !success) {
			const code = refused(write.operation, status, payload);
			return code
				? ({ type: "refused", providerCode: code } as const)
				: ({ type: "unavailable" } as const);
		}
		const result = schema.safeParse(payload);
		return result.success
			? ({ type: "accepted", data: result.data } as const)
			: ({ type: "invalid" } as const);
	} catch {
		if (!write) signal.throwIfAborted();
		return { type: "unavailable" } as const;
	}
}

export function read<T>(
	connection: Connection,
	log: Log,
	signal: AbortSignal,
	path: string,
	schema: z.ZodType<T>,
) {
	return request(connection, log, signal, path, schema);
}

export function post<T>(
	connection: Connection,
	log: Log,
	signal: AbortSignal,
	schema: z.ZodType<T>,
	write: Write,
) {
	const path =
		write.operation === "collect" ? "/checkout-sessions" : "/refunds";
	return request(connection, log, signal, path, schema, write);
}
