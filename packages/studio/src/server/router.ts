import type * as z from "zod";

import type { DatabaseLane } from "../lanes/database";
import {
	cancelRequestSchema,
	DATABASE_LANE_BASE,
	decodeRowsQuery,
	queryRequestSchema,
} from "../lanes/database/contract";
import type {
	CancelResult,
	DatabaseErrorBody,
	QueryResult,
	RowCount,
	RowsPage,
	SchemaSnapshot,
} from "../lanes/database/contract";
import {
	DATABASE_ERROR_STATUS,
	StudioDatabaseError,
} from "../lanes/database/errors";
import type { DomainRoute } from "../lanes/domain";
import { DOMAIN_LANE_BASE, matchDomainRoute } from "../lanes/domain";
import { studioActor } from "../lanes/domain/actor";
import { DOMAIN_ERROR_STATUS } from "../lanes/domain/errors";
import { DomainFile } from "../lanes/domain/file";
import type { JobsRouteHandlers } from "../lanes/jobs";
import { JOBS_LANE_BASE, matchJobsRoute } from "../lanes/jobs";
import { JOBS_ERROR_STATUS } from "../lanes/jobs/contract";
import type {
	ApiVersionList,
	OpenApiDocument,
	ReferenceLane,
	ReferencePlayground,
} from "../lanes/reference";
import {
	REFERENCE_APP_BASE,
	REFERENCE_LANE_BASE,
	REFERENCE_PROXY_URL_PARAM,
	REFERENCE_VERSION_PARAM,
} from "../lanes/reference/contract";
import {
	REFERENCE_ERROR_STATUS,
	StudioReferenceError,
	toReferenceError,
} from "../lanes/reference/errors";
import type { StreamSettler, SystemRoute } from "../lanes/system";
import {
	resolveSystemRoute,
	SYSTEM_ERROR_STATUS,
	SYSTEM_LANE_BASE,
} from "../lanes/system";
import { WRITE_BODY_LIMIT_BYTES, parseWriteJson } from "../lanes/write-json";
import type { HandshakeInfo } from "./handshake";
import type { RpcJournal, RpcJournalEntry, RpcLane } from "./journal";
import type { StudioGuard } from "./security";
import type { ShellAssets } from "./shell-bundle";
import type { ReferenceAssets, StaticAssets } from "./static";
import type { StudioHeaders, StudioRequest, StudioResponse } from "./transport";

const CORS_HEADERS = {
	"access-control-allow-methods":
		"GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
	"access-control-allow-headers":
		"content-type, x-studio-token, authorization, accept, idempotency-key, senly-version",
	"access-control-allow-private-network": "true",
	"access-control-max-age": "86400",
} as const;

const SAFE_HEADER_LIST_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z,\s]+$/;

const preflightAllowHeaders = (
	request: StudioRequest,
	corsOrigin: string | null,
): string => {
	const requested = headerGet(
		request.headers,
		"access-control-request-headers",
	);
	if (
		corsOrigin === null ||
		requested === null ||
		!SAFE_HEADER_LIST_RE.test(requested)
	) {
		return CORS_HEADERS["access-control-allow-headers"];
	}
	const merged = new Set(
		CORS_HEADERS["access-control-allow-headers"]
			.split(",")
			.map((name) => name.trim().toLowerCase())
			.filter(Boolean),
	);
	for (const part of requested.split(",")) {
		const normalized = part.trim().toLowerCase();
		if (normalized.length > 0) merged.add(normalized);
	}
	return [...merged].join(", ");
};

export type StudioRouterContext = {
	guard: StudioGuard;
	allowedOrigins: string[];
	shellAssets: ShellAssets;
	handshake: HandshakeInfo;
	database: DatabaseLane | null;
	domain: DomainRoute[] | null;
	system: SystemRoute[] | null;
	jobs: JobsRouteHandlers | null;
	journal: RpcJournal | null;
	reference: ReferenceLane | null;
	referenceAssets: ReferenceAssets;
};

const headerGet = (headers: StudioHeaders, name: string): string | null => {
	const value = headers[name.toLowerCase()];
	if (value === undefined) return null;
	return Array.isArray(value) ? value.join(", ") : value;
};

const jsonHeaders = (corsOrigin: string | null): Record<string, string> => {
	const entries: [string, string][] = [["content-type", "application/json"]];
	if (corsOrigin !== null) {
		entries.push(["access-control-allow-origin", corsOrigin]);
	}
	return Object.fromEntries(entries);
};

const respond = (
	response: StudioResponse,
	status: number,
	body: string | Uint8Array,
	headers: Record<string, string>,
): void => {
	response.writeHead(status, headers);
	response.end(body);
};

type DatabaseWriteProgress = Pick<RpcJournalEntry, "writeCount" | "applied">;

const writeProgress = new WeakMap<StudioResponse, DatabaseWriteProgress>();

const runSettlement = new WeakMap<StudioResponse, Promise<void>>();

type StreamProgress = Pick<RpcJournalEntry, "streamMs" | "events">;

const streamProgress = new WeakMap<StudioResponse, StreamProgress>();

const streamSettlement = new WeakMap<StudioResponse, Promise<void>>();

const classifyRpc = (
	method: string,
	url: URL,
	routes: DomainRoute[] | null,
	systemRoutes: SystemRoute[] | null,
): { lane: RpcLane; op: string } | null => {
	if (url.pathname === "/api/studio/handshake")
		return { lane: "handshake", op: "handshake.get" };
	if (
		url.pathname === DOMAIN_LANE_BASE ||
		url.pathname.startsWith(`${DOMAIN_LANE_BASE}/`)
	) {
		const matched =
			routes === null ? null : matchDomainRoute(routes, url, method);
		return {
			lane: "domain",
			op: matched !== null && matched.ok ? matched.route.op : "unknown",
		};
	}
	if (url.pathname.startsWith(`${SYSTEM_LANE_BASE}/`)) {
		const matched =
			systemRoutes === null
				? null
				: resolveSystemRoute(systemRoutes, url, method);
		return {
			lane: "system",
			op: matched !== null && matched.ok ? matched.route.op : "unknown",
		};
	}
	if (url.pathname.startsWith(`${JOBS_LANE_BASE}/`)) {
		const matched = matchJobsRoute(method, url.pathname);
		return { lane: "jobs", op: matched.ok ? matched.route.op : "unknown" };
	}
	if (url.pathname.startsWith(`${DATABASE_LANE_BASE}/`))
		return {
			lane: "database",
			op: `database.${url.pathname.slice(DATABASE_LANE_BASE.length + 1)}`,
		};
	if (url.pathname.startsWith(`${REFERENCE_LANE_BASE}/`))
		return {
			lane: "reference",
			op: `reference.${url.pathname.slice(REFERENCE_LANE_BASE.length + 1)}`,
		};
	return null;
};

export const handleStudioRequest = async (
	request: StudioRequest,
	response: StudioResponse,
	ctx: StudioRouterContext,
): Promise<void> => {
	const origin = headerGet(request.headers, "origin");
	const corsOrigin =
		origin !== null && ctx.allowedOrigins.includes(origin) ? origin : null;

	if (request.method === "OPTIONS") {
		const allowHeaders = preflightAllowHeaders(request, corsOrigin);
		const headers =
			corsOrigin === null
				? { ...CORS_HEADERS, "access-control-allow-headers": allowHeaders }
				: {
						...CORS_HEADERS,
						"access-control-allow-headers": allowHeaders,
						"access-control-allow-origin": corsOrigin,
						vary: "origin, access-control-request-headers",
					};
		respond(response, 204, "", headers);
		return;
	}

	const url = new URL(request.url ?? "/", "http://127.0.0.1");

	const rpc = classifyRpc(request.method ?? "GET", url, ctx.domain, ctx.system);
	const journal = ctx.journal;
	if (rpc !== null && journal !== null) {
		let recorded = false;
		const record = (status: number, settled?: Promise<void>): void => {
			if (recorded) return;
			recorded = true;
			const write = (): void => {
				const entry: RpcJournalEntry = {
					at: new Date().toISOString(),
					lane: rpc.lane,
					op: rpc.op,
					actor: studioActor(ctx.handshake.environment),
					outcome: status < 400 ? "ok" : "error",
					status,
					method: request.method ?? "GET",
					path: url.pathname,
				};
				const progress =
					writeProgress.get(response) ?? streamProgress.get(response);
				journal.record(
					progress === undefined ? entry : { ...entry, ...progress },
				);
			};
			if (settled === undefined) {
				write();
				return;
			}
			void settled.then(write);
		};
		response.on("close", () => {
			if (response.writableFinished) {
				record(response.statusCode);
				return;
			}
			const stream = streamSettlement.get(response);
			if (stream !== undefined) {
				void stream.then(() => record(200));
				return;
			}
			record(499, runSettlement.get(response));
		});
	}

	if (url.pathname === "/api/studio/handshake") {
		const verdict = ctx.guard.authorize({
			headers: {
				get: (name: string) => headerGet(request.headers, name),
			},
			url: url.href,
		});
		if (!verdict.ok) {
			respond(
				response,
				verdict.status,
				JSON.stringify({ error: verdict.reason }),
				{ "content-type": "application/json" },
			);
			return;
		}
		respond(
			response,
			200,
			JSON.stringify(ctx.handshake),
			jsonHeaders(corsOrigin),
		);
		return;
	}

	if (
		url.pathname === `${DATABASE_LANE_BASE}/schema` ||
		url.pathname === `${DATABASE_LANE_BASE}/rows` ||
		url.pathname === `${DATABASE_LANE_BASE}/count` ||
		url.pathname === `${DATABASE_LANE_BASE}/query` ||
		url.pathname === `${DATABASE_LANE_BASE}/cancel`
	) {
		return serveDatabase(request, response, url, ctx, corsOrigin);
	}

	if (url.pathname === `${REFERENCE_LANE_BASE}/proxy`) {
		return serveReferenceProxy(request, response, url, ctx, corsOrigin);
	}

	if (
		url.pathname === `${REFERENCE_LANE_BASE}/versions` ||
		url.pathname === `${REFERENCE_LANE_BASE}/schema` ||
		url.pathname === `${REFERENCE_LANE_BASE}/playground`
	) {
		return serveReference(request, response, url, ctx, corsOrigin);
	}

	if (
		url.pathname === DOMAIN_LANE_BASE ||
		url.pathname.startsWith(`${DOMAIN_LANE_BASE}/`)
	) {
		return serveDomain(request, response, url, ctx, corsOrigin);
	}

	if (url.pathname.startsWith(`${SYSTEM_LANE_BASE}/`)) {
		return serveSystem(request, response, url, ctx, corsOrigin);
	}

	if (url.pathname.startsWith(`${JOBS_LANE_BASE}/`)) {
		return serveJobs(request, response, url, ctx, corsOrigin);
	}

	if (
		url.pathname === REFERENCE_APP_BASE ||
		url.pathname.startsWith(`${REFERENCE_APP_BASE}/`)
	) {
		return serveAsset(request, response, url, ctx.referenceAssets);
	}

	if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
		respond(
			response,
			404,
			JSON.stringify({
				code: "unknown_route",
				message: `no studio route answers ${url.pathname}.`,
			}),
			{ "content-type": "application/json" },
		);
		return;
	}

	return serveAsset(request, response, url, ctx.shellAssets);
};

const DATABASE_BODY_LIMIT_BYTES = 512 * 1024;

const REFERENCE_PROXY_BODY_LIMIT_BYTES = 1024 * 1024;

const REFERENCE_PROXY_METHODS: ReadonlySet<string> = new Set([
	"GET",
	"HEAD",
	"POST",
	"PUT",
	"PATCH",
	"DELETE",
]);

const REFERENCE_PROXY_BODY_METHODS: ReadonlySet<string> = new Set([
	"POST",
	"PUT",
	"PATCH",
	"DELETE",
]);

const STRIPPED_PROXY_REQUEST_HEADERS: ReadonlySet<string> = new Set([
	"origin",
	"referer",
	"host",
	"x-studio-token",
	"connection",
	"keep-alive",
	"transfer-encoding",
	"content-length",
	"te",
	"trailer",
	"upgrade",
	"proxy-authorization",
	"proxy-connection",
]);

const STRIPPED_PROXY_RESPONSE_HEADERS: ReadonlySet<string> = new Set([
	"connection",
	"keep-alive",
	"transfer-encoding",
	"content-length",
	"te",
	"trailer",
	"upgrade",
]);

type RawBodyRead =
	| { ok: true; bytes: Uint8Array<ArrayBuffer> }
	| { ok: false; message: string };

const readRawBody = (
	request: StudioRequest,
	limit: number,
	lane: string,
): Promise<RawBodyRead> => {
	const tooLarge = `the request body is larger than the ${limit} bytes the ${lane} lane accepts.`;
	const declared = Number(headerGet(request.headers, "content-length") ?? "");
	if (Number.isFinite(declared) && declared > limit) {
		return Promise.resolve({ ok: false, message: tooLarge });
	}

	return new Promise<RawBodyRead>((resolve) => {
		const chunks: Uint8Array[] = [];
		let size = 0;
		let settled = false;
		const settle = (result: RawBodyRead): void => {
			if (settled) return;
			settled = true;
			resolve(result);
		};

		request.on("data", (chunk: Uint8Array) => {
			size += chunk.length;
			if (size > limit) {
				request.pause?.();
				settle({ ok: false, message: tooLarge });
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () => {
			const bytes = new Uint8Array(size);
			let offset = 0;
			for (const chunk of chunks) {
				bytes.set(chunk, offset);
				offset += chunk.length;
			}
			settle({ ok: true, bytes });
		});
		request.on("error", () =>
			settle({ ok: false, message: "the request body could not be read." }),
		);
		request.on("close", () =>
			settle({ ok: false, message: "the request body could not be read." }),
		);
	});
};

const MUTATING_METHODS: ReadonlySet<string> = new Set([
	"POST",
	"PUT",
	"DELETE",
]);

const utf8 = new TextDecoder();

type BodyRead = { ok: true; text: string } | { ok: false; message: string };

const readBody = (
	request: StudioRequest,
	limit: number,
	lane: string,
): Promise<BodyRead> => {
	const tooLarge = `the request body is larger than the ${limit} bytes the ${lane} lane accepts.`;
	const declared = Number(headerGet(request.headers, "content-length") ?? "");
	if (Number.isFinite(declared) && declared > limit) {
		return Promise.resolve({ ok: false, message: tooLarge });
	}

	return new Promise<BodyRead>((resolve) => {
		const chunks: Uint8Array[] = [];
		let size = 0;
		let settled = false;
		const settle = (result: BodyRead): void => {
			if (settled) return;
			settled = true;
			resolve(result);
		};

		request.on("data", (chunk: Uint8Array) => {
			size += chunk.length;
			if (size > limit) {
				request.pause?.();
				settle({ ok: false, message: tooLarge });
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () => {
			const bytes = new Uint8Array(size);
			let offset = 0;
			for (const chunk of chunks) {
				bytes.set(chunk, offset);
				offset += chunk.length;
			}
			settle({ ok: true, text: utf8.decode(bytes) });
		});
		request.on("error", () =>
			settle({ ok: false, message: "the request body could not be read." }),
		);
		request.on("close", () =>
			settle({ ok: false, message: "the request body could not be read." }),
		);
	});
};

const serveDomain = async (
	request: StudioRequest,
	response: StudioResponse,
	url: URL,
	ctx: StudioRouterContext,
	corsOrigin: string | null,
): Promise<void> => {
	const headers = jsonHeaders(corsOrigin);

	const verdict = ctx.guard.authorize({
		headers: { get: (name: string) => headerGet(request.headers, name) },
		url: url.href,
	});
	if (!verdict.ok) {
		respond(
			response,
			verdict.status,
			JSON.stringify({ error: verdict.reason }),
			headers,
		);
		return;
	}

	const routes = ctx.domain;
	if (routes === null) {
		respond(
			response,
			DOMAIN_ERROR_STATUS.domain_unavailable,
			JSON.stringify({
				code: "domain_unavailable",
				message:
					"this connector was started without a domain lane, so no senly objects can be read.",
			}),
			headers,
		);
		return;
	}

	const method = request.method ?? "GET";
	const mutating = MUTATING_METHODS.has(method);

	if (mutating && ctx.handshake.readOnly) {
		respond(
			response,
			DOMAIN_ERROR_STATUS.read_only,
			JSON.stringify({
				code: "read_only",
				message: `this connector is running read-only, so ${method} ${url.pathname} was not run against the instance.`,
			}),
			headers,
		);
		return;
	}

	const match = matchDomainRoute(routes, url, method);
	if (!match.ok) {
		if (match.reason === "method_not_allowed") {
			respond(
				response,
				405,
				JSON.stringify({
					code: "method_not_allowed",
					message: `${method} is not allowed on ${url.pathname}; this path answers ${match.allow.join(", ")}.`,
				}),
				{ ...headers, allow: match.allow.join(", ") },
			);
			return;
		}

		respond(
			response,
			404,
			JSON.stringify({
				code: "unknown_route",
				message: `no domain route answers ${url.pathname}.`,
			}),
			headers,
		);
		return;
	}

	let payload: unknown;
	if (mutating) {
		const body = await readBody(request, WRITE_BODY_LIMIT_BYTES, "domain");
		if (!body.ok) {
			respond(
				response,
				DOMAIN_ERROR_STATUS.invalid_input,
				JSON.stringify({ code: "invalid_input", message: body.message }),
				{ ...headers, connection: "close" },
			);
			response.on("finish", () => request.destroy?.());
			return;
		}

		if (body.text.trim() !== "") {
			const parsed = parseWriteJson(body.text);
			if (!parsed.ok) {
				respond(
					response,
					DOMAIN_ERROR_STATUS.invalid_input,
					JSON.stringify({ code: "invalid_input", message: parsed.message }),
					headers,
				);
				return;
			}
			payload = parsed.value;
		}
	}

	const result = await match.route.handle(url, payload);
	if (result.body instanceof DomainFile) {
		respond(response, result.status, result.body.bytes, {
			...headers,
			"content-type": result.body.contentType,
			"content-disposition": `attachment; filename="${result.body.filename}"`,
			"cache-control": "private, no-store",
			"access-control-expose-headers": "content-disposition",
		});
		return;
	}
	respond(response, result.status, JSON.stringify(result.body), headers);
};

const jobsError = (
	response: StudioResponse,
	code: keyof typeof JOBS_ERROR_STATUS,
	message: string,
	headers: Record<string, string>,
): void =>
	respond(
		response,
		JOBS_ERROR_STATUS[code],
		JSON.stringify({ code, message }),
		headers,
	);

const serveJobs = async (
	request: StudioRequest,
	response: StudioResponse,
	url: URL,
	ctx: StudioRouterContext,
	corsOrigin: string | null,
): Promise<void> => {
	const headers = jsonHeaders(corsOrigin);

	const verdict = ctx.guard.authorize({
		headers: { get: (name: string) => headerGet(request.headers, name) },
		url: url.href,
	});
	if (!verdict.ok) {
		respond(
			response,
			verdict.status,
			JSON.stringify({ error: verdict.reason }),
			headers,
		);
		return;
	}

	const handlers = ctx.jobs;
	if (handlers === null) {
		jobsError(
			response,
			"jobs_unavailable",
			"this connector was started without a jobs lane, so no queues can be read.",
			headers,
		);
		return;
	}

	const method = request.method ?? "GET";
	const mutating = MUTATING_METHODS.has(method);

	if (mutating && ctx.handshake.readOnly) {
		jobsError(
			response,
			"read_only",
			`this connector is running read-only, so ${method} ${url.pathname} was not run against the queues.`,
			headers,
		);
		return;
	}

	const match = matchJobsRoute(method, url.pathname);
	if (!match.ok) {
		if (match.reason === "method_not_allowed") {
			jobsError(
				response,
				"method_not_allowed",
				`${method} is not allowed on ${url.pathname}; this path answers ${match.allow.join(", ")}.`,
				{ ...headers, allow: match.allow.join(", ") },
			);
			return;
		}
		jobsError(
			response,
			"unknown_route",
			`no jobs route answers ${url.pathname}.`,
			headers,
		);
		return;
	}

	let payload: unknown;
	if (mutating) {
		const body = await readBody(request, WRITE_BODY_LIMIT_BYTES, "jobs");
		if (!body.ok) {
			jobsError(response, "invalid_input", body.message, {
				...headers,
				connection: "close",
			});
			response.on("finish", () => request.destroy?.());
			return;
		}
		if (body.text.trim() !== "") {
			const parsed = parseWriteJson(body.text);
			if (!parsed.ok) {
				jobsError(response, "invalid_input", parsed.message, headers);
				return;
			}
			payload = parsed.value;
		}
	}

	const result = await handlers[match.route.op]({
		params: match.params,
		url,
		body: payload,
	});
	respond(response, result.status, JSON.stringify(result.body), headers);
};

const serveSystem = async (
	request: StudioRequest,
	response: StudioResponse,
	url: URL,
	ctx: StudioRouterContext,
	corsOrigin: string | null,
): Promise<void> => {
	const headers = jsonHeaders(corsOrigin);

	const verdict = ctx.guard.authorize({
		headers: { get: (name: string) => headerGet(request.headers, name) },
		url: url.href,
	});
	if (!verdict.ok) {
		respond(
			response,
			verdict.status,
			JSON.stringify({ error: verdict.reason }),
			headers,
		);
		return;
	}

	const routes = ctx.system;
	if (routes === null) {
		respond(
			response,
			SYSTEM_ERROR_STATUS.no_context,
			JSON.stringify({
				code: "no_context",
				message:
					"this connector was started without a system lane, so nothing can be streamed.",
			}),
			headers,
		);
		return;
	}

	const method = request.method ?? "GET";
	const match = resolveSystemRoute(routes, url, method);
	if (!match.ok) {
		if (match.reason === "method_not_allowed") {
			respond(
				response,
				405,
				JSON.stringify({
					code: "method_not_allowed",
					message: `${method} is not allowed on ${url.pathname}; this path answers ${match.allow.join(", ")}.`,
				}),
				{ ...headers, allow: match.allow.join(", ") },
			);
			return;
		}

		respond(
			response,
			404,
			JSON.stringify({
				code: "unknown_route",
				message: `no system route answers ${url.pathname}.`,
			}),
			headers,
		);
		return;
	}

	const settlement = Promise.withResolvers<void>();
	streamSettlement.set(response, settlement.promise);
	const settle: StreamSettler = (info) => {
		streamProgress.set(response, info);
		settlement.resolve();
	};
	await match.route.handle(request, response, url, corsOrigin, settle);
};

const invalidQuery = (
	error: z.ZodError,
	subject: string,
): StudioDatabaseError => {
	const issue = error.issues[0];
	return new StudioDatabaseError(
		"invalid_query",
		issue === undefined
			? `the ${subject} could not be parsed.`
			: `${issue.path.join(".") || subject}: ${issue.message}`,
	);
};

const runConsole = async (
	lane: DatabaseLane,
	response: StudioResponse,
	url: URL,
	text: string,
): Promise<QueryResult | CancelResult> => {
	let payload: unknown;
	try {
		payload = JSON.parse(text);
	} catch {
		throw new StudioDatabaseError(
			"invalid_query",
			"the request body is not valid json.",
		);
	}

	if (url.pathname === `${DATABASE_LANE_BASE}/cancel`) {
		const parsed = cancelRequestSchema.safeParse(payload);
		if (!parsed.success) throw invalidQuery(parsed.error, "body");
		return lane.cancel(parsed.data.runId);
	}

	const parsed = queryRequestSchema.safeParse(payload);
	if (!parsed.success) throw invalidQuery(parsed.error, "body");
	const runId = parsed.data.runId;
	const closed = (): void => {
		if (response.writableFinished) return;
		void lane.cancel(runId);
	};
	response.on("close", closed);
	const settled = Promise.withResolvers<void>();
	runSettlement.set(response, settled.promise);
	try {
		const result = await lane.query(parsed.data);
		if ("statements" in result) {
			const writes = result.statements.filter(
				(statement) => statement.kind === "write",
			).length;
			if (writes > 0) writeProgress.set(response, { writeCount: writes });
		}
		return result;
	} catch (error) {
		if (
			error instanceof StudioDatabaseError &&
			error.statements !== undefined
		) {
			const applied = error.statements.filter(
				(statement) => statement.kind === "write",
			).length;
			if (applied > 0) writeProgress.set(response, { applied });
		}
		throw error;
	} finally {
		response.off("close", closed);
		settled.resolve();
	}
};

const readDatabase = async (
	lane: DatabaseLane,
	url: URL,
): Promise<SchemaSnapshot | RowsPage | RowCount> => {
	if (url.pathname === `${DATABASE_LANE_BASE}/schema`) return lane.schema();

	const parsed = decodeRowsQuery(url.searchParams);
	if (!parsed.success) throw invalidQuery(parsed.error, "query");
	return url.pathname === `${DATABASE_LANE_BASE}/rows`
		? lane.rows(parsed.data)
		: lane.count(parsed.data);
};

const serveDatabase = async (
	request: StudioRequest,
	response: StudioResponse,
	url: URL,
	ctx: StudioRouterContext,
	corsOrigin: string | null,
): Promise<void> => {
	const headers = jsonHeaders(corsOrigin);

	const verdict = ctx.guard.authorize({
		headers: { get: (name: string) => headerGet(request.headers, name) },
		url: url.href,
	});
	if (!verdict.ok) {
		respond(
			response,
			verdict.status,
			JSON.stringify({ error: verdict.reason }),
			headers,
		);
		return;
	}

	const lane = ctx.database;
	if (lane === null) {
		const error = new StudioDatabaseError(
			"no_sql_access",
			"this connector was started without a readable database, so the explorer has nothing to read.",
		);
		respond(
			response,
			DATABASE_ERROR_STATUS[error.code],
			JSON.stringify({ code: error.code, message: error.message }),
			headers,
		);
		return;
	}

	const consoleRoute =
		url.pathname === `${DATABASE_LANE_BASE}/query` ||
		url.pathname === `${DATABASE_LANE_BASE}/cancel`;
	const method = request.method ?? "GET";
	const allowed = consoleRoute ? "POST" : "GET";
	if (method !== allowed) {
		const error = new StudioDatabaseError(
			"invalid_query",
			`${method} is not allowed on ${url.pathname}; this path answers ${allowed}.`,
		);
		respond(
			response,
			DATABASE_ERROR_STATUS[error.code],
			JSON.stringify({ code: error.code, message: error.message }),
			{ ...headers, allow: allowed },
		);
		return;
	}

	try {
		if (!consoleRoute) {
			respond(
				response,
				200,
				JSON.stringify(await readDatabase(lane, url)),
				headers,
			);
			return;
		}

		const body = await readBody(request, DATABASE_BODY_LIMIT_BYTES, "database");
		if (!body.ok) {
			respond(
				response,
				DATABASE_ERROR_STATUS.invalid_query,
				JSON.stringify({ code: "invalid_query", message: body.message }),
				{ ...headers, connection: "close" },
			);
			response.on("finish", () => request.destroy?.());
			return;
		}
		respond(
			response,
			200,
			JSON.stringify(await runConsole(lane, response, url, body.text)),
			headers,
		);
	} catch (error) {
		const mapped =
			error instanceof StudioDatabaseError
				? error
				: new StudioDatabaseError(
						"query_failed",
						"the database lane could not answer this request.",
					);
		let body: DatabaseErrorBody = {
			code: mapped.code,
			message: mapped.message,
		};
		if (mapped.statement !== null) {
			body = { ...body, statement: mapped.statement };
		}
		if (mapped.preview !== null) {
			body = { ...body, preview: mapped.preview };
		}
		if (mapped.statements !== undefined) {
			body = { ...body, statements: mapped.statements };
		}
		respond(
			response,
			DATABASE_ERROR_STATUS[mapped.code],
			JSON.stringify(body),
			headers,
		);
	}
};

const readReference = async (
	lane: ReferenceLane,
	url: URL,
): Promise<ApiVersionList | OpenApiDocument | ReferencePlayground> => {
	if (url.pathname === `${REFERENCE_LANE_BASE}/versions`)
		return lane.versions();
	if (url.pathname === `${REFERENCE_LANE_BASE}/playground`)
		return lane.playground();

	const requested = url.searchParams.get(REFERENCE_VERSION_PARAM);
	return lane.schema(requested ?? undefined);
};

const serveReference = async (
	request: StudioRequest,
	response: StudioResponse,
	url: URL,
	ctx: StudioRouterContext,
	corsOrigin: string | null,
): Promise<void> => {
	const headers = jsonHeaders(corsOrigin);

	const verdict = ctx.guard.authorize({
		headers: { get: (name: string) => headerGet(request.headers, name) },
		url: url.href,
	});
	if (!verdict.ok) {
		respond(
			response,
			verdict.status,
			JSON.stringify({ error: verdict.reason }),
			headers,
		);
		return;
	}

	const failure =
		request.method === "GET"
			? null
			: new StudioReferenceError(
					"method_not_allowed",
					`the reference lane is read-only; ${request.method ?? "that method"} is not allowed.`,
				);
	const lane = ctx.reference;
	if (failure !== null || lane === null) {
		const error =
			failure ??
			new StudioReferenceError(
				"no_reference",
				"this connector was started without a reference lane, so no api document can be generated.",
			);
		respond(
			response,
			REFERENCE_ERROR_STATUS[error.code],
			JSON.stringify({ code: error.code, message: error.message }),
			headers,
		);
		return;
	}

	try {
		respond(
			response,
			200,
			JSON.stringify(await readReference(lane, url)),
			headers,
		);
	} catch (error) {
		const mapped = toReferenceError(error);
		respond(
			response,
			REFERENCE_ERROR_STATUS[mapped.code],
			JSON.stringify({ code: mapped.code, message: mapped.message }),
			headers,
		);
	}
};

const parseProxyTarget = (url: URL): URL | null => {
	const raw = url.searchParams.get(REFERENCE_PROXY_URL_PARAM);
	if (raw === null || raw.trim() === "") return null;
	try {
		const target = new URL(raw);
		if (target.protocol !== "http:" && target.protocol !== "https:")
			return null;
		return target;
	} catch {
		return null;
	}
};

const buildProxyRequestHeaders = (source: StudioHeaders): Headers => {
	const forwarded = new Headers();
	for (const [rawName, value] of Object.entries(source)) {
		if (value === undefined) continue;
		const name = rawName.toLowerCase();
		if (
			STRIPPED_PROXY_REQUEST_HEADERS.has(name) ||
			name.startsWith("sec-fetch-") ||
			name.startsWith("sec-ch-")
		) {
			continue;
		}
		if (Array.isArray(value)) {
			for (const entry of value) forwarded.append(name, entry);
		} else {
			forwarded.set(name, value);
		}
	}
	return forwarded;
};

const buildProxyResponseHeaders = (
	upstream: Headers,
	corsOrigin: string | null,
): Record<string, string> => {
	const entries: [string, string][] = [];
	const exposed: string[] = [];
	let existingVary: string | undefined;
	upstream.forEach((value, rawName) => {
		const name = rawName.toLowerCase();
		if (
			STRIPPED_PROXY_RESPONSE_HEADERS.has(name) ||
			name.startsWith("access-control-")
		) {
			return;
		}
		if (name === "vary") {
			existingVary = value;
			return;
		}
		entries.push([name, value]);
		exposed.push(name);
	});
	if (corsOrigin !== null) {
		entries.push(["access-control-allow-origin", corsOrigin]);
		if (exposed.length > 0) {
			entries.push(["access-control-expose-headers", exposed.join(", ")]);
		}
		const vary =
			existingVary === undefined
				? "origin"
				: existingVary.toLowerCase().includes("origin")
					? existingVary
					: `${existingVary}, origin`;
		entries.push(["vary", vary]);
	} else if (existingVary !== undefined) {
		entries.push(["vary", existingVary]);
	}
	return Object.fromEntries(entries);
};

const serveReferenceProxy = async (
	request: StudioRequest,
	response: StudioResponse,
	url: URL,
	ctx: StudioRouterContext,
	corsOrigin: string | null,
): Promise<void> => {
	const headers = jsonHeaders(corsOrigin);

	const verdict = ctx.guard.authorize({
		headers: { get: (name: string) => headerGet(request.headers, name) },
		url: url.href,
	});
	if (!verdict.ok) {
		respond(
			response,
			verdict.status,
			JSON.stringify({ error: verdict.reason }),
			headers,
		);
		return;
	}

	const method = (request.method ?? "GET").toUpperCase();
	if (!REFERENCE_PROXY_METHODS.has(method)) {
		const error = new StudioReferenceError(
			"method_not_allowed",
			`${method} is not allowed on the reference playground proxy.`,
		);
		respond(
			response,
			REFERENCE_ERROR_STATUS[error.code],
			JSON.stringify({ code: error.code, message: error.message }),
			{ ...headers, allow: [...REFERENCE_PROXY_METHODS].join(", ") },
		);
		return;
	}

	const lane = ctx.reference;
	if (lane === null || lane.proxy === undefined) {
		const error = new StudioReferenceError(
			lane === null ? "no_reference" : "proxy_unavailable",
			lane === null
				? "this connector was started without a reference lane, so playground requests cannot be executed."
				: "this connector was started without an in-process instance handler, so playground requests cannot be executed.",
		);
		respond(
			response,
			REFERENCE_ERROR_STATUS[error.code],
			JSON.stringify({ code: error.code, message: error.message }),
			headers,
		);
		return;
	}

	if (ctx.handshake.readOnly && REFERENCE_PROXY_BODY_METHODS.has(method)) {
		const error = new StudioReferenceError(
			"read_only",
			`this connector is running read-only, so ${method} playground requests are refused.`,
		);
		respond(
			response,
			REFERENCE_ERROR_STATUS[error.code],
			JSON.stringify({ code: error.code, message: error.message }),
			headers,
		);
		return;
	}

	const target = parseProxyTarget(url);
	if (target === null) {
		const error = new StudioReferenceError(
			"invalid_target",
			`missing or invalid "${REFERENCE_PROXY_URL_PARAM}" query parameter for the playground proxy.`,
		);
		respond(
			response,
			REFERENCE_ERROR_STATUS[error.code],
			JSON.stringify({ code: error.code, message: error.message }),
			headers,
		);
		return;
	}

	let bodyBytes: Uint8Array<ArrayBuffer> | undefined;
	if (REFERENCE_PROXY_BODY_METHODS.has(method)) {
		const body = await readRawBody(
			request,
			REFERENCE_PROXY_BODY_LIMIT_BYTES,
			"reference",
		);
		if (!body.ok) {
			respond(
				response,
				413,
				JSON.stringify({ code: "invalid_target", message: body.message }),
				{ ...headers, connection: "close" },
			);
			response.on("finish", () => request.destroy?.());
			return;
		}
		if (body.bytes.byteLength > 0) {
			bodyBytes = body.bytes;
		}
	}

	const controller = new AbortController();
	let closed = false;
	const onClose = (): void => {
		closed = true;
		controller.abort();
	};
	response.on("close", onClose);

	try {
		const webRequest = new Request(target.href, {
			method,
			headers: buildProxyRequestHeaders(request.headers),
			body: bodyBytes,
			signal: controller.signal,
		});
		const upstream = await lane.proxy(webRequest);
		if (closed) {
			await upstream.body?.cancel().catch(() => {});
			return;
		}

		const outHeaders = buildProxyResponseHeaders(upstream.headers, corsOrigin);
		response.writeHead(upstream.status, outHeaders);

		if (method === "HEAD" || upstream.body === null) {
			response.end();
			return;
		}

		const isEventStream =
			upstream.headers
				.get("content-type")
				?.split(";", 1)[0]
				?.trim()
				.toLowerCase() === "text/event-stream";
		if (isEventStream) {
			response.flushHeaders?.();
		}

		const reader = upstream.body.getReader();
		const cancelReader = (): void => {
			void reader.cancel().catch(() => {});
		};
		response.on("close", cancelReader);
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done || closed) break;
				if (value !== undefined && value.byteLength > 0) {
					response.write(value);
				}
			}
		} finally {
			response.off("close", cancelReader);
			reader.releaseLock();
		}
		if (!closed && !response.writableFinished) {
			response.end();
		}
	} catch (error) {
		if (closed || response.writableFinished) return;
		const mapped = toReferenceError(error);
		respond(
			response,
			REFERENCE_ERROR_STATUS[mapped.code],
			JSON.stringify({ code: mapped.code, message: mapped.message }),
			headers,
		);
	} finally {
		response.off("close", onClose);
	}
};

const serveAsset = async (
	request: StudioRequest,
	response: StudioResponse,
	url: URL,
	assets: StaticAssets,
): Promise<void> => {
	if (request.method !== "GET" && request.method !== "HEAD") {
		respond(response, 405, "method not allowed", {
			"content-type": "text/plain; charset=utf-8",
			allow: "GET, HEAD",
		});
		return;
	}

	const asset = await assets.serve(url.pathname);
	respond(response, asset.status, asset.body, asset.headers);
};
