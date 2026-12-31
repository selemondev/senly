import * as z from "zod";

import { discardResponse } from "../http";
import {
	type CallbackRoutes,
	type Currency,
	defineProviderLog,
	type ProviderContext,
	type ProviderHealth,
} from "../index";
import { digest } from "../payments/binding";
import type { flutterwaveEnv } from "./catalog";
import { apiErrors } from "./errors";
import type { Channel } from "./methods";
import { envelope, payload, reference } from "./records";

type Context = ProviderContext<typeof flutterwaveEnv, CallbackRoutes, Channel>;
export interface Post {
	collect: {
		path: "/payments";
		body: {
			tx_ref: string;
			amount: string;
			currency: Currency;
			redirect_url: string;
			payment_options: string;
			customer: { email: string };
		};
	};
	refund: {
		path: `/transactions/${string}/refund`;
		body: { amount: number; comments: string; callbackurl: string };
	};
}
export type Operation = keyof Post;
export type Log = ReturnType<typeof defineProviderLog>;

export function connect({ config, key, scope, mode, callbacks }: Context) {
	const account = config.accountId;
	const domain = digest("flutterwave", account, mode, key, scope);
	const tag = (operation: Operation, ref: string) =>
		digest(domain, operation, ref).slice(0, 32) + "-" + ref;
	return {
		account,
		config,
		key,
		mode,
		webhook: callbacks.url("webhook"),
		tag,
		localReference(operation: Operation, value: string) {
			const ref = value.slice(value.indexOf("-") + 1);
			if (reference.safeParse(ref).success && value === tag(operation, ref))
				return ref;
		},
	};
}

export type Connection = ReturnType<typeof connect>;

const problem = z.object({
	status: z.literal("error"),
	message: z.string(),
	data: z.null().optional(),
});

const lookupErrors = new Map<string, "not_found" | "denied">([
	["not found", "not_found"],
	["transaction not found", "not_found"],
	["no transaction was found", "not_found"],
	["no transaction was found for this id", "not_found"],
	["refund not found", "not_found"],
	["no refund was found", "not_found"],
	["error: refund id not found", "not_found"],
	["unauthorized", "denied"],
]);

function failure(status: number, message: string | undefined, write: boolean) {
	if (status === 401 || status === 403) return { type: "denied" } as const;
	if (!write && status === 404) return { type: "not_found" } as const;
	if (!write && status === 400 && message) {
		const type = lookupErrors.get(message.toLowerCase().replace(/\.$/, ""));
		if (type) return { type } as const;
	}
	if (write && status === 400 && message) {
		if (/^amount should be above (?:NGN\s*100|KES\s*10)\.?$/i.test(message))
			return { type: "refused", providerCode: "below_minimum" } as const;
		if (
			/^(?:invalid email(?: address)?|customer email is required)\.?$/i.test(
				message,
			)
		)
			return { type: "refused", providerCode: "invalid_email" } as const;
		if (
			/^(?:invalid (?:amount|currency|redirect url)|(?:amount|currency|tx_ref) is required)\.?$/i.test(
				message,
			)
		)
			return { type: "refused", providerCode: "invalid_request" } as const;
	}
	return { type: "unavailable" } as const;
}

export async function request<T>(
	{ config }: Connection,
	log: Log,
	signal: AbortSignal,
	path: string,
	schema: z.ZodType<T>,
	body?: Post[Operation]["body"],
) {
	const method = body ? "POST" : "GET";
	const start = performance.now();
	log.set({ request: { method, statusCode: null, durationMs: null } });
	try {
		signal.throwIfAborted();
		const response = await fetch("https://api.flutterwave.com/v3" + path, {
			method,
			headers: {
				Authorization: `Bearer ${config.secretKey}`,
				Accept: "application/json",
				...(body && { "Content-Type": "application/json" }),
			},
			body: body && JSON.stringify(body),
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
		if (status !== 200 && status !== 400) {
			await discardResponse(response);
			return failure(status, undefined, !!body);
		}
		const bytes = new Uint8Array(await response.arrayBuffer());
		signal.throwIfAborted();
		if (status !== 200)
			return failure(status, payload(bytes, problem)?.message, !!body);
		const data = payload(bytes, schema);
		return data === undefined
			? ({ type: "invalid" } as const)
			: ({ type: "accepted", data } as const);
	} catch {
		if (!body) signal.throwIfAborted();
		return { type: "unavailable" } as const;
	}
}

const balances = envelope(z.array(z.object({ currency: z.string().min(1) })));

export async function health(
	connection: Connection,
	signal: AbortSignal,
): Promise<ProviderHealth> {
	const log = defineProviderLog({
		action: "flutterwave.account.health",
		provider: { provider: connection.key },
		details: { mode: connection.mode },
	});
	const reply = await request(connection, log, signal, "/balances", balances);
	if (reply.type === "accepted")
		return { status: "passed", holdSettlement: false };
	if (reply.type === "denied") {
		const error = apiErrors.FLUTTERWAVE_ACCESS_DENIED;
		log.error(error.message, { outcome: "failed", error });
		return { status: "failed", holdSettlement: true, code: error.code };
	}
	const error = apiErrors.FLUTTERWAVE_HEALTH_UNAVAILABLE;
	log.warn(error.message, { outcome: "degraded", error });
	return { status: "inconclusive", holdSettlement: true, code: error.code };
}
