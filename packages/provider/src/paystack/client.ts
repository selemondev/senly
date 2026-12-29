import * as z from "zod";

import { discardResponse } from "../http";
import {
	type CallbackRoutes,
	defineProviderLog,
	type PaymentMoney,
	type ProviderContext,
	type ProviderHealth,
} from "../index";
import { digest } from "../payments/binding";
import type { paystackEnv } from "./catalog";
import { apiErrors } from "./errors";
import { envelope, parsePayload } from "./records";

type Settings = Pick<
	ProviderContext<typeof paystackEnv, CallbackRoutes>,
	"config" | "mode" | "key" | "scope"
>;

export function connect({ config, mode, key, scope }: Settings) {
	const account = config.integrationId;
	return {
		account,
		config,
		mode,
		key,
		tag: (reference: string) =>
			digest("paystack", account, mode, scope, key, reference),
	};
}

export type Connection = ReturnType<typeof connect>;

export interface PostBody {
	collect: {
		reference: string;
		email: string;
		amount: string;
		currency: PaymentMoney["currency"];
		channels: readonly string[];
		callback_url?: string;
		metadata: string;
	};
	refund: {
		reference: string;
		transaction: string;
		amount: number;
		currency: PaymentMoney["currency"];
	};
}

const validation = z.object({
	status: z.literal(false),
	type: z.literal("validation_error"),
	code: z.enum([
		"missing_params",
		"invalid_params",
		"invalid_email",
		"invalid_amount",
		"invalid_currency",
	]),
	message: z.string().optional(),
});

const timeout = envelope(
	z.object({ payment_session_timeout: z.int().nonnegative() }),
);

export async function request<T>(
	{ config }: Connection,
	log: ReturnType<typeof defineProviderLog>,
	signal: AbortSignal,
	path: string,
	schema: z.ZodType<T>,
	body?: PostBody[keyof PostBody],
) {
	const method = body ? "POST" : "GET";
	const start = performance.now();
	log.set({ request: { method, statusCode: null, durationMs: null } });
	try {
		const response = await fetch(`https://api.paystack.co${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${config.secretKey}`,
				"Content-Type": "application/json",
			},
			body: body && JSON.stringify(body),
			signal,
			redirect: "error",
		});
		const { status } = response;
		log.set({
			request: {
				method,
				statusCode: status,
				durationMs: Math.round(performance.now() - start),
			},
		});
		if (status === 200 || (body && status === 201)) {
			const bytes = new Uint8Array(await response.arrayBuffer());
			signal.throwIfAborted();
			const data = parsePayload(bytes, schema);
			return data === undefined
				? ({ type: "invalid" } as const)
				: ({ type: "accepted", data } as const);
		}
		if (body && status === 400) {
			const error = parsePayload(
				new Uint8Array(await response.arrayBuffer()),
				validation,
			);
			if (error && !/duplicate|already|reference/i.test(error.message ?? ""))
				return { type: "rejected", code: error.code } as const;
		} else await discardResponse(response);
		if (status === 401 || status === 403)
			return { type: "denied", code: String(status) } as const;
		if (status === 404) return { type: "not_found" } as const;
	} catch {
		signal.throwIfAborted();
	}
	return { type: "unavailable" } as const;
}

export async function health(
	connection: Connection,
	signal: AbortSignal,
): Promise<ProviderHealth> {
	const log = defineProviderLog({
		action: "paystack.integration.health",
		provider: { provider: connection.key },
		details: { mode: connection.mode },
	});
	const reply = await request(
		connection,
		log,
		signal,
		"/integration/payment_session_timeout",
		timeout,
	);
	if (reply.type === "accepted")
		return { status: "passed", holdSettlement: false };
	if (reply.type === "denied") {
		const error = apiErrors.PAYSTACK_ACCESS_DENIED;
		log.error(error.message, { outcome: "failed", error });
		return { status: "failed", holdSettlement: true, code: error.code };
	}
	const error = apiErrors.PAYSTACK_HEALTH_UNAVAILABLE;
	log.warn(error.message, { outcome: "degraded", error });
	return { status: "inconclusive", holdSettlement: true, code: error.code };
}
