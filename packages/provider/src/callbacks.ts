import { trimTrailing } from "@senly/shared";

import type {
	CallbackRelayByKind,
	CallbackRelayPolicy,
} from "./callback-relay";
import { resolveCallbackRelay } from "./callback-relay";
import type { ProviderFact } from "./contract";
import { readFact } from "./operations";
import { isText } from "./validation";

export type CallbackRelayPolicies<R extends CallbackRoutes> = {
	readonly [Name in keyof R]?: CallbackRelayByKind[R[Name]["kind"]];
};

export type CallbackRoute =
	| {
			readonly kind: "event";
			readonly relay?: CallbackRelayByKind["event"];
			readonly method: "POST";
			readonly path: string;
			readonly automatic?: true;
	  }
	| {
			readonly kind: "validation";
			readonly relay?: CallbackRelayByKind["validation"];
			readonly method: "POST";
			readonly path: string;
	  }
	| {
			readonly kind: "return";
			readonly method: "GET";
			readonly path: string;
			readonly relay?: CallbackRelayByKind["return"];
	  };

export type CallbackRoutes = Readonly<Record<string, CallbackRoute>>;

export interface CallbackRequest {
	readonly body: Uint8Array;
	readonly headers: Headers;
	readonly query: URLSearchParams;
	readonly sourceIp: string | null;
	readonly receivedAt: Date;
}

export interface CallbackEvent {
	readonly response: Response;
	readonly facts: readonly ProviderFact[];
	readonly eventId: string | null;
	/** The original attempt reference when the provider can verify it. */
	readonly reference?: string | null;
	/** Protected provider evidence for a later status check. */
	readonly evidence?: string | null;
}

type Operation<T> = (
	request: CallbackRequest,
	signal: AbortSignal,
) => T | Promise<T>;

type Handlers = {
	event: { verify: Operation<boolean>; handle: Operation<CallbackEvent> };
	validation: { verify: Operation<boolean>; handle: Operation<Response> };
	return: { verify?: never; handle: Operation<Response> };
};

export type CallbackHandlers<R extends CallbackRoutes> = {
	readonly [Name in keyof R]: Handlers[R[Name]["kind"]];
};

export type CallbackResult =
	| ({ kind: "event" } & CallbackEvent)
	| { kind: "return"; response: Response }
	| { kind: "validation"; response: Response }
	| { kind: "untrusted" };

export interface BoundCallback {
	readonly name: string;
	readonly relay: CallbackRelayPolicy;
	readonly method: CallbackRoute["method"];
	readonly kind: CallbackRoute["kind"];
	readonly url: string;
	readonly dispatch: (
		request: CallbackRequest,
		signal: AbortSignal,
	) => Promise<CallbackResult>;
}

const PATH = /^(?:\/[a-zA-Z0-9_-][a-zA-Z0-9._~-]*)+$/;

export function assertProviderKey(key: string): void {
	if (
		!isText(key) ||
		!/^[a-z][a-z0-9_-]*$/.test(key) ||
		key === "constructor"
	) {
		throw new TypeError(
			"Use a provider key starting with a lowercase letter and containing only lowercase letters, digits, underscores and hyphens. The name constructor is reserved.",
		);
	}
}

export function defineCallback<const Route extends CallbackRoute>(
	route: Route,
): Route {
	if (
		!isText(route.path) ||
		!PATH.test(route.path) ||
		!(
			(route.kind === "return" && route.method === "GET") ||
			((route.kind === "event" || route.kind === "validation") &&
				route.method === "POST")
		)
	) {
		throw new TypeError(
			"Use GET for a browser return and POST for an event or validation. A callback path must start with / and contain only literal path segments.",
		);
	}
	if (route.relay !== undefined) resolveCallbackRelay(route.kind, route.relay);
	return route;
}

function callbackBase(baseURL: string, mode: "live" | "test"): string {
	const url = URL.parse(baseURL);
	if (
		!isText(baseURL) ||
		!url ||
		!/^https?:\/\/[^/\\\s@?#]+(?:\/[a-zA-Z0-9_-][a-zA-Z0-9._~-]*)*\/?$/i.test(
			baseURL,
		) ||
		url.username ||
		url.password ||
		(url.protocol !== "https:" &&
			!(
				mode === "test" &&
				["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
			))
	) {
		throw new TypeError(
			"Use an absolute HTTPS callback base URL without credentials, query or fragment. HTTP is allowed on localhost in test mode.",
		);
	}
	return trimTrailing(url.href, "/");
}

function snapshot(request: CallbackRequest): CallbackRequest {
	return {
		body: Uint8Array.from(request.body),
		headers: new Headers(request.headers),
		query: new URLSearchParams(request.query),
		sourceIp: request.sourceIp,
		receivedAt: new Date(request.receivedAt),
	};
}

function bindCallback(
	name: string,
	{ method, kind }: CallbackRoute,
	url: string,
	handler: Handlers[keyof Handlers] | undefined,
	relay?: CallbackRelayPolicy,
): BoundCallback {
	const handle: Operation<CallbackEvent | Response> | undefined =
		handler?.handle;
	const verify = handler?.verify;
	if (!(handle instanceof Function)) {
		throw new TypeError(`Missing handler for callback "${name}".`);
	}
	if (kind !== "return" && !(verify instanceof Function)) {
		throw new TypeError(`Missing verifier for callback "${name}".`);
	}
	const dispatch: BoundCallback["dispatch"] = async (request, signal) => {
		signal.throwIfAborted();
		const received = snapshot(request);
		if (kind !== "return") {
			const trusted = await verify?.call(handler, snapshot(received), signal);
			signal.throwIfAborted();
			if (trusted !== true) return { kind: "untrusted" };
		}
		const result = await handle.call(handler, received, signal);
		signal.throwIfAborted();
		if (kind !== "event") {
			if (!(result instanceof Response)) {
				throw new TypeError(`Callback "${name}" must return a Response.`);
			}
			return { kind, response: result };
		}
		if (result instanceof Response)
			throw new TypeError(`Invalid event from callback "${name}".`);
		const { response, facts, eventId, reference, evidence } = result;
		if (
			!(response instanceof Response) ||
			!Array.isArray(facts) ||
			(eventId !== null && !isText(eventId)) ||
			(reference != null && !isText(reference)) ||
			(evidence != null && !isText(evidence))
		) {
			throw new TypeError(`Invalid event from callback "${name}".`);
		}
		return {
			kind,
			response,
			facts: Array.from(facts, readFact),
			eventId,
			reference,
			evidence,
		};
	};
	const policy = resolveCallbackRelay(kind, relay);
	return Object.freeze({ name, method, kind, url, dispatch, relay: policy });
}

export function providerCallbackRoutes<const R extends CallbackRoutes>(
	routes: R,
	baseURL: string,
	key: string,
	mode: "test" | "live",
	requiresHttps = false,
) {
	if (requiresHttps && URL.parse(baseURL)?.protocol !== "https:") return null;
	return createCallbackRoutes(routes, baseURL, key, mode);
}

export function createCallbackRoutes<const R extends CallbackRoutes>(
	routes: R,
	baseURL: string,
	key: string,
	mode: "test" | "live",
) {
	assertProviderKey(key);
	const base = callbackBase(baseURL, mode);
	const prefix = `${base}/providers/${key}`;
	const urls = new Map<string, string>();
	const paths = new Set<string>();
	const entries = Object.entries(routes).map(([name, definition]) => {
		if (!isText(name))
			throw new TypeError("A nonempty callback name is required.");
		const route = defineCallback({ ...definition });
		const { method, path } = route;
		const id = `${method} ${path}`;
		if (paths.has(id)) throw new TypeError(`Duplicate callback route: ${id}`);
		paths.add(id);
		const url = prefix + path;
		urls.set(name, url);
		return { name, url, route };
	});
	return {
		url(name: keyof R & string): string {
			const url = urls.get(name);
			if (!url) throw new TypeError(`Unknown callback "${name}".`);
			return url;
		},
		bind(
			handlers: CallbackHandlers<R>,
			policies?: CallbackRelayPolicies<R>,
			enabled?: readonly string[],
		): readonly BoundCallback[] {
			return Object.freeze(
				entries
					.filter(({ name }) => !enabled || enabled.includes(name))
					.map(({ name, url, route }) =>
						bindCallback(
							name,
							route,
							url,
							handlers && Object.hasOwn(handlers, name)
								? handlers[name]
								: undefined,
							policies && Object.hasOwn(policies, name)
								? policies[name]
								: route.relay,
						),
					),
			);
		},
	};
}
