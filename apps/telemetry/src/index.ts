import { MAX_BODY_BYTES, telemetryBatchSchema } from "@senly/telemetry/schema";

import type { D1Database } from "./d1";
import { readSummary } from "./summary";

// Cloudflare's Workers Rate Limiting binding.
interface RateLimiter {
	limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
	DB: D1Database;
	EVENTS_RATE_LIMITER: RateLimiter;
	TELEMETRY_READ_TOKEN?: string;
}

const RETENTION_DAYS = 400;
const DAY_MS = 86_400_000;

// OR IGNORE drops replays: (session_id, event, client_timestamp) is unique.
const INSERT_EVENT = `INSERT OR IGNORE INTO events (
	received_at, client_timestamp, event, schema_version, anonymous_id, project_id, session_id,
	package_name, senly_version, os, arch, runtime, runtime_version, ci, node_env, properties
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`;

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const { pathname } = new URL(request.url);

		if (pathname === "/v1/events") {
			if (request.method !== "POST") return methodNotAllowed("POST");
			// The IP is only a rate-limit key: it is never stored, logged or passed further.
			const { success } = await env.EVENTS_RATE_LIMITER.limit({
				key: request.headers.get("cf-connecting-ip") ?? "unknown",
			});
			if (!success) {
				return Response.json({ error: "rate_limited" }, { status: 429 });
			}
			return ingest(request, env.DB);
		}
		if (pathname === "/v1/summary") {
			if (request.method !== "GET") return methodNotAllowed("GET");
			return summary(request, env);
		}
		if (pathname === "/health") {
			if (request.method !== "GET") return methodNotAllowed("GET");
			return new Response("ok");
		}
		return Response.json({ error: "not_found" }, { status: 404 });
	},

	async scheduled(
		controller: { scheduledTime: number },
		env: Env,
	): Promise<void> {
		const cutoff = new Date(
			controller.scheduledTime - RETENTION_DAYS * DAY_MS,
		).toISOString();
		await env.DB.prepare("DELETE FROM events WHERE received_at < ?1")
			.bind(cutoff)
			.run();
	},
};

function methodNotAllowed(allow: string): Response {
	return Response.json(
		{ error: "method_not_allowed" },
		{ status: 405, headers: { allow } },
	);
}

// Only the body is read: no header or `request.cf` value reaches storage or a log line.
async function ingest(request: Request, db: D1Database): Promise<Response> {
	const contentType = request.headers
		.get("content-type")
		?.split(";")[0]
		?.trim()
		.toLowerCase();
	if (contentType !== "application/json") {
		return Response.json({ error: "unsupported_media_type" }, { status: 415 });
	}
	const text =
		Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES
			? null
			: await readBody(request, MAX_BODY_BYTES);
	if (text === null) {
		return Response.json({ error: "payload_too_large" }, { status: 413 });
	}

	let payload: unknown;
	try {
		payload = JSON.parse(text);
	} catch {
		return Response.json({ error: "invalid_json" }, { status: 400 });
	}

	const parsed = telemetryBatchSchema.safeParse(payload);
	if (!parsed.success) {
		const issues = parsed.error.issues.map((issue) => ({
			path: issue.path.map(String).join("."),
			message: issue.message,
		}));
		return Response.json({ error: "invalid_payload", issues }, { status: 400 });
	}

	const receivedAt = new Date().toISOString();
	const insert = db.prepare(INSERT_EVENT);
	await db.batch(
		parsed.data.events.map((event) =>
			insert.bind(
				receivedAt,
				event.timestamp,
				event.event,
				event.schemaVersion,
				event.anonymousId,
				event.projectId,
				event.sessionId,
				event.packageName,
				event.senlyVersion,
				event.environment.os,
				event.environment.arch,
				event.environment.runtime,
				event.environment.runtimeVersion,
				event.environment.ci ? 1 : 0,
				event.environment.nodeEnv,
				JSON.stringify(event.properties),
			),
		),
	);

	return new Response(null, { status: 202 });
}

// Streams the body so a client that omits or understates Content-Length still cannot push more
// than `limit` bytes into memory. Returns null once the limit is passed.
async function readBody(
	request: Request,
	limit: number,
): Promise<string | null> {
	if (!request.body) return "";
	const reader = request.body.getReader();
	const decoder = new TextDecoder();
	let size = 0;
	let text = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return text + decoder.decode();
		size += value.byteLength;
		if (size > limit) {
			await reader.cancel();
			return null;
		}
		text += decoder.decode(value, { stream: true });
	}
}

async function summary(request: Request, env: Env): Promise<Response> {
	const presented = request.headers
		.get("authorization")
		?.match(/^Bearer (.+)$/)?.[1];
	if (
		!env.TELEMETRY_READ_TOKEN ||
		!presented ||
		!(await tokensMatch(presented, env.TELEMETRY_READ_TOKEN))
	) {
		return Response.json(
			{ error: "unauthorized" },
			{ status: 401, headers: { "www-authenticate": "Bearer" } },
		);
	}

	const raw = new URL(request.url).searchParams.get("days") ?? "30";
	const days = /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
	if (days < 1 || days > 365) {
		return Response.json(
			{ error: "invalid_days", message: "days must be 1 to 365" },
			{ status: 400 },
		);
	}

	return Response.json(await readSummary(env.DB, days, Date.now()));
}

// Compares SHA-256 digests byte by byte without an early exit, so the response time reveals
// neither the token's length nor how many leading characters matched.
async function tokensMatch(
	presented: string,
	expected: string,
): Promise<boolean> {
	const encoder = new TextEncoder();
	const a = new Uint8Array(
		await crypto.subtle.digest("SHA-256", encoder.encode(presented)),
	);
	const b = new Uint8Array(
		await crypto.subtle.digest("SHA-256", encoder.encode(expected)),
	);
	let difference = 0;
	for (let index = 0; index < a.length; index++)
		difference |= a[index]! ^ b[index]!;
	return difference === 0;
}
