import type { ProviderFact, ProviderMode } from "../contract";
import { isText } from "../validation";
import type { BoundCallback, CallbackRequest } from "./routes";
import { validateProviderKey } from "./routes";

export interface CallbackSource {
	readonly registration: string;
	readonly providerId: string;
	readonly mode: ProviderMode;
	readonly account: string;
	readonly merchant: string;
	readonly testClock: string | null;
}

export interface Inbound {
	readonly source: CallbackSource;
	readonly route: string;
	readonly eventId: string | null;
	readonly facts: readonly ProviderFact[];
	readonly evidence: string | null;
	readonly reference: string | null;
}

export type Callback =
	| { type: "event"; event: Inbound; response: Response }
	| {
			type: "return" | "validation" | "untrusted" | "unmatched";
			response: Response;
	  };

function bindSource({
	registration,
	providerId,
	mode,
	account,
	merchant,
	testClock,
}: CallbackSource): CallbackSource {
	validateProviderKey(registration);
	validateProviderKey(providerId);
	if (!isText(account) || !isText(merchant))
		throw new TypeError("A callback requires a merchant and provider account.");
	if (mode !== "live" && mode !== "test")
		throw new TypeError("Expected test or live mode.");
	if (testClock !== null && (mode !== "test" || !isText(testClock)))
		throw new TypeError(
			"A callback test clock requires test mode and a clock ID.",
		);
	return Object.freeze({
		registration,
		providerId,
		mode,
		account,
		merchant,
		testClock,
	});
}

export function createDispatcher(
	entries: readonly {
		source: CallbackSource;
		callbacks: readonly BoundCallback[];
	}[],
) {
	const routes = new Map<
		string,
		{ source: CallbackSource; callback: BoundCallback }
	>();
	for (const entry of entries) {
		const source = bindSource(entry.source);
		for (const callback of entry.callbacks) {
			const path = new URL(callback.url).pathname;
			const key = `${callback.method} ${path}`;
			if (routes.has(key))
				throw new TypeError(`Duplicate callback route: ${key}`);
			routes.set(key, { source, callback });
		}
	}

	return async function dispatch(
		request: CallbackRequest & { method: string; path: string },
		signal: AbortSignal,
	): Promise<Callback> {
		const route = routes.get(`${request.method} ${request.path}`);
		if (!route)
			return {
				type: "unmatched",
				response: new Response(null, { status: 404 }),
			};
		const { callback, source } = route;
		const result = await callback.dispatch(request, signal);
		if (
			result.type === "untrusted" ||
			result.type !== callback.type ||
			(result.type === "event" &&
				result.facts.some(
					(fact) => "account" in fact && fact.account !== source.account,
				))
		)
			return {
				type: "untrusted",
				response: new Response(null, { status: 403 }),
			};
		if (result.type !== "event")
			return { type: result.type, response: result.response };
		return {
			type: "event",
			event: {
				source,
				route: callback.name,
				eventId: result.eventId,
				facts: result.facts,
				evidence: result.evidence ?? null,
				reference: result.reference ?? null,
			},
			response: result.response,
		};
	};
}
