import type Stripe from "stripe";
import { initialTransition, transition } from "xstate";

import { discardResponse } from "../http";
import type {
	CallbackRoutes,
	defineProviderLog,
	ProviderContext,
	RefundInput,
} from "../index";
import type { stripeEnv } from "./catalog";
import { apiErrors } from "./errors";
import { createRecords } from "./records";
import {
	type RequestEvent,
	type RequestPurpose,
	requestMachine,
} from "./request.machine";

type Settings = Pick<
	ProviderContext<typeof stripeEnv, CallbackRoutes>,
	"config" | "key" | "mode" | "scope"
>;
export const stripePeer = { name: "stripe", range: "^23.4.0" } as const;
const importPeer = (name: string): Promise<{ default: typeof Stripe }> =>
	import(name);

export async function connect({ config, key, mode, scope }: Settings) {
	const { default: sdk } = await importPeer(stripePeer.name).catch(() => {
		throw new Error(apiErrors.STRIPE_SDK_MISSING.message);
	});
	const owner = {
		senly_account: config.accountId,
		senly_registration: key,
		senly_scope: scope,
	};
	return {
		config,
		key,
		mode,
		sdk,
		owner,
		records: createRecords(owner, mode, config.checkoutDomain),
	};
}

export type Connection = Awaited<ReturnType<typeof connect>>;

export function createRequest(
	{ config, sdk, records }: Connection,
	purpose: RequestPurpose,
	log: ReturnType<typeof defineProviderLog>,
	signal?: AbortSignal,
) {
	let [state] = initialTransition(requestMachine, purpose);
	function advance(event: RequestEvent) {
		signal?.throwIfAborted();
		if (!state.can(event))
			throw new Error(apiErrors.STRIPE_REQUEST_BLOCKED.message);
		[state] = transition(requestMachine, state, event);
	}

	async function dispatch(url: URL | RequestInfo, init?: RequestInit) {
		const method = init?.method ?? "GET";
		if (method !== "GET" && method !== "POST")
			throw new Error(apiErrors.STRIPE_REQUEST_BLOCKED.message);
		advance({ type: method });
		const start = performance.now();
		log.set({
			request: { method, requestId: null, statusCode: null, durationMs: null },
		});
		const response = await fetch(url, {
			...init,
			redirect: "error",
			signal:
				signal && init?.signal
					? AbortSignal.any([signal, init.signal])
					: (signal ?? init?.signal),
		});
		const id = response.headers.get("request-id");
		log.set({
			request: {
				method,
				requestId: id && /^req_[a-zA-Z0-9]{1,100}$/.test(id) ? id : null,
				statusCode: response.status,
				durationMs: Math.round(performance.now() - start),
			},
		});
		if (
			response.status !== 200 &&
			(response.status < 400 || response.status >= 500)
		) {
			await discardResponse(response);
			throw new Error(apiErrors.STRIPE_INVALID_RESPONSE.message);
		}
		return response;
	}
	const httpClient = sdk.createFetchHttpClient(Object.assign(dispatch, fetch));

	return {
		api: new sdk(config.secretKey, {
			apiVersion: "2026-12-16.endive",
			httpClient,
			timeout: 10_000,
			maxNetworkRetries: 0,
			telemetry: false,
		}),
		checkOriginal(
			refund: RefundInput,
			original: Stripe.Response<Stripe.PaymentIntent>,
		) {
			const { data: intent } = records.original.safeParse(original);
			advance({ type: "CHECK_ORIGINAL", refund, intent });
			return state.matches("refundable");
		},
		get submitted() {
			return state.matches("submitted");
		},
	};
}
