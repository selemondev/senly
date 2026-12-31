import type { RelayCallback } from "@senly/core/plugins";
import { createRemoteJWKSet, jwtVerify } from "jose";

type StudioBindings = {
	ASSETS: { fetch(request: Request): Promise<Response> };
	STUDIO_HOST: string;
	STUDIO_MODE: "development" | "production";
} & Partial<{
	EXPOSE: "callbacks" | "studio";
	CALLBACKS: string;
	ACCESS_AUD: string;
	ACCESS_ISSUER: string;
	STUDIO_OWNER: string;
	RELAY: {
		getByName(hostname: string): { fetch(request: Request): Promise<Response> };
	};
}>;

let certificates:
	| { issuer: string; keys: ReturnType<typeof createRemoteJWKSet> }
	| undefined;

async function authenticated(request: Request, env: StudioBindings) {
	const assertion = request.headers.get("cf-access-jwt-assertion");
	const {
		ACCESS_ISSUER: issuer,
		ACCESS_AUD: audience,
		STUDIO_OWNER: owner,
	} = env;
	if (!assertion || !issuer || !audience || !owner) return false;
	if (certificates?.issuer !== issuer) {
		const url = new URL("/cdn-cgi/access/certs", issuer);
		certificates = { issuer, keys: createRemoteJWKSet(url) };
	}
	try {
		const { payload } = await jwtVerify(assertion, certificates.keys, {
			issuer,
			audience,
			algorithms: ["RS256"],
			requiredClaims: ["exp", "sub", "email"],
		});
		return payload.email === owner;
	} catch {
		return false;
	}
}

function privateResponse(response: Response) {
	const result = new Response(response.body, response);
	result.headers.set("cache-control", "private, no-store");
	result.headers.set("x-content-type-options", "nosniff");
	result.headers.set("referrer-policy", "same-origin");
	result.headers.set(
		"content-security-policy",
		"frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
	);
	result.headers.delete("set-cookie");
	result.headers.delete("access-control-allow-origin");
	return result;
}

const routes = new WeakMap<StudioBindings, Map<string, Set<string>>>();

function methodsFor(env: StudioBindings, path: string) {
	let paths = routes.get(env);
	if (!paths) {
		paths = new Map();
		const callbacks: RelayCallback[] = JSON.parse(env.CALLBACKS ?? "[]");
		for (const callback of callbacks) {
			const methods = paths.get(callback.path) ?? new Set<string>();
			methods.add(callback.kind === "return" ? "GET" : "POST");
			paths.set(callback.path, methods);
		}
		routes.set(env, paths);
	}
	return paths.get(path);
}

async function callbackResponse(
	request: Request,
	relay: NonNullable<StudioBindings["RELAY"]>,
	name: string,
) {
	const headers = new Headers(request.headers);
	for (const header of [
		"cookie",
		"cf-access-jwt-assertion",
		"cf-access-authenticated-user-email",
		"x-studio-token",
		"x-senly-relay-auth",
	])
		headers.delete(header);
	const result = privateResponse(
		await relay.getByName(name).fetch(new Request(request, { headers })),
	);
	result.headers.set(
		"content-security-policy",
		"sandbox; default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
	);
	result.headers.delete("service-worker-allowed");
	return result;
}

export default {
	async fetch(request: Request, env: StudioBindings): Promise<Response> {
		const url = new URL(request.url);
		const missing = () => new Response("Not found", { status: 404 });
		if (url.origin !== "https://" + env.STUDIO_HOST) return missing();
		const production = env.STUDIO_MODE === "production";
		if (!production && env.STUDIO_MODE !== "development") return missing();
		const callbacks = !production && env.EXPOSE === "callbacks";
		const name = callbacks ? `callbacks:${url.hostname}` : url.hostname;
		if (url.pathname === "/__senly/relay") {
			if (
				(!production && !callbacks) ||
				!env.RELAY ||
				request.method !== "GET" ||
				request.headers.get("upgrade")?.toLowerCase() !== "websocket" ||
				request.headers.has("origin") ||
				!request.headers.has("x-senly-relay-auth")
			)
				return missing();
			return env.RELAY.getByName(name).fetch(request);
		}
		if (request.headers.has("upgrade") || url.pathname.startsWith("/__senly/"))
			return missing();
		if (callbacks) {
			const methods = methodsFor(env, url.pathname);
			if (methods) {
				if (
					!env.RELAY ||
					!methods.has(request.method) ||
					url.pathname.startsWith("/api/studio/") ||
					request.headers.has("service-worker")
				)
					return missing();
				return callbackResponse(request, env.RELAY, name);
			}
		}
		if (production && !(await authenticated(request, env)))
			return new Response("Forbidden", { status: 403 });
		if (url.pathname.startsWith("/api/studio/")) {
			if (!production || !env.RELAY) return missing();
			const origin = request.headers.get("origin");
			if (
				request.headers.get("x-studio-token") !== "cloudflare-access" ||
				(origin !== null && origin !== url.origin) ||
				(!["GET", "HEAD"].includes(request.method) && !origin)
			)
				return new Response("Forbidden", { status: 403 });
			const headers = new Headers();
			for (const name of [
				"content-type",
				"accept",
				"idempotency-key",
				"senly-version",
				"last-event-id",
			]) {
				const value = request.headers.get(name);
				if (value !== null) headers.set(name, value);
			}
			const relay = env.RELAY.getByName(url.hostname);
			const response = await relay.fetch(new Request(request, { headers }));
			return privateResponse(response);
		}
		if (
			!["GET", "HEAD"].includes(request.method) ||
			url.pathname.startsWith("/api/")
		)
			return missing();
		return privateResponse(await env.ASSETS.fetch(request));
	},
};
