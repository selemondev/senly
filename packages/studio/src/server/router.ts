// Node-free on purpose: the CLI's node:http server and the in-browser docs demo share this router.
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
import { STUDIO_ACTOR } from "../lanes/domain/actor";
import { DOMAIN_ERROR_STATUS } from "../lanes/domain/errors";
import type { JobsRouteHandlers } from "../lanes/jobs";
import { JOBS_LANE_BASE, matchJobsRoute } from "../lanes/jobs";
import { JOBS_ERROR_STATUS } from "../lanes/jobs/contract";
import type { ReferenceLane } from "../lanes/reference";
import {
	REFERENCE_APP_BASE,
	REFERENCE_LANE_BASE,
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
import type { HandshakeInfo } from "./handshake";
import type { RpcJournal, RpcJournalEntry, RpcLane } from "./journal";
import type { StudioGuard } from "./security";
import type { ShellAssets } from "./shell-bundle";
import type { ReferenceAssets, StaticAssets } from "./static";
import type { StudioHeaders, StudioRequest, StudioResponse } from "./transport";

const CORS_HEADERS = {
	"access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
	"access-control-allow-headers": "content-type, x-studio-token",
	"access-control-allow-private-network": "true",
	"access-control-max-age": "86400",
} as const;

export type StudioRouterContext = {
	guard: StudioGuard;
	allowedOrigins: string[];
	shellAssets: ShellAssets;
	handshake: HandshakeInfo;
	database: DatabaseLane | null;
	domain: DomainRoute[] | null;
	system: SystemRoute[] | null;
	/** `null` only in suites that boot a bare connector; a lane with no queues answers `jobs_unavailable` itself. */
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

const respond = (
	response: StudioResponse,
	status: number,
	body: string | Uint8Array,
	headers: Record<string, string>,
): void => {
	response.writeHead(status, headers);
	response.end(body);
};

// Keyed by response because the run and the journal hook both hold it, and the entry dies with it.
type DatabaseWriteProgress = Pick<RpcJournalEntry, "writeCount" | "applied">;

const writeProgress = new WeakMap<StudioResponse, DatabaseWriteProgress>();

// The abandon path waits on this before writing the 499, since the socket can die before the counts are in.
const runSettlement = new WeakMap<StudioResponse, Promise<void>>();

// Counts only, never frame text; keyed by response for the same reason.
type StreamProgress = Pick<RpcJournalEntry, "streamMs" | "events">;

const streamProgress = new WeakMap<StudioResponse, StreamProgress>();

// A stream's hang-up is its normal end, so the journal waits on this to write a 200 with counts instead of a 499.
const streamSettlement = new WeakMap<StudioResponse, Promise<void>>();

// `null` means a static file, which would bury the audit trail; an unmatched path inside a lane still journals as `unknown`.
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
		// Match with the method so the journal names the op actually asked for; a 404 or 405 has none.
		const matched =
			routes === null ? null : matchDomainRoute(routes, url, method);
		return {
			lane: "domain",
			op: matched !== null && matched.ok ? matched.route.op : "unknown",
		};
	}
	if (url.pathname.startsWith(`${SYSTEM_LANE_BASE}/`)) {
		// Same as the domain branch: the op is the stream actually named, or `unknown`.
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
		// The route table is static, so the op is known even before the lane is consulted.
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

/** Settles once the request is answered; a stream counts as answered when its headers are sent. */
export const handleStudioRequest = async (
	request: StudioRequest,
	response: StudioResponse,
	ctx: StudioRouterContext,
): Promise<void> => {
	const origin = headerGet(request.headers, "origin");
	const corsOrigin =
		origin !== null && ctx.allowedOrigins.includes(origin) ? origin : null;

	if (request.method === "OPTIONS") {
		const headers: Record<string, string> = { ...CORS_HEADERS };
		if (corsOrigin !== null)
			headers["access-control-allow-origin"] = corsOrigin;
		respond(response, 204, "", headers);
		return;
	}

	const url = new URL(request.url ?? "/", "http://127.0.0.1");

	// One hook above every branch, so no lane can forget to journal.
	const rpc = classifyRpc(request.method ?? "GET", url, ctx.domain, ctx.system);
	const journal = ctx.journal;
	if (rpc !== null && journal !== null) {
		// Recorded on `close`, not `finish`, so a client that drops mid-run still leaves a 499 line.
		// `close` can fire before the run settles, so that path waits; the cancel and statement_timeout bound it.
		let recorded = false;
		const record = (status: number, settled?: Promise<void>): void => {
			if (recorded) return;
			recorded = true;
			const write = (): void => {
				const entry: RpcJournalEntry = {
					at: new Date().toISOString(),
					lane: rpc.lane,
					op: rpc.op,
					actor: STUDIO_ACTOR,
					outcome: status < 400 ? "ok" : "error",
					status,
					method: request.method ?? "GET",
					path: url.pathname,
				};
				// Only console responses carry write progress and only streams carry counts, so presence is the gate.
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
			// A stream's hang-up journals as a 200 with counts; a death before any stream opened stays a 499.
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
		const headers: Record<string, string> = {
			"content-type": "application/json",
		};
		if (corsOrigin !== null)
			headers["access-control-allow-origin"] = corsOrigin;
		respond(response, 200, JSON.stringify(ctx.handshake), headers);
		return;
	}

	if (
		url.pathname === `${DATABASE_LANE_BASE}/schema` ||
		url.pathname === `${DATABASE_LANE_BASE}/rows` ||
		url.pathname === `${DATABASE_LANE_BASE}/count` ||
		url.pathname === `${DATABASE_LANE_BASE}/query` ||
		url.pathname === `${DATABASE_LANE_BASE}/cancel`
	) {
		// `serveDatabase` answers every failure itself, so nothing escapes this handler.
		return serveDatabase(request, response, url, ctx, corsOrigin);
	}

	if (
		url.pathname === `${REFERENCE_LANE_BASE}/versions` ||
		url.pathname === `${REFERENCE_LANE_BASE}/schema`
	) {
		// `serveReference` answers every failure itself, so nothing escapes this handler.
		return serveReference(request, response, url, ctx, corsOrigin);
	}

	if (
		url.pathname === DOMAIN_LANE_BASE ||
		url.pathname.startsWith(`${DOMAIN_LANE_BASE}/`)
	) {
		// `serveDomain` answers every failure itself, so nothing escapes this handler.
		return serveDomain(request, response, url, ctx, corsOrigin);
	}

	if (url.pathname.startsWith(`${SYSTEM_LANE_BASE}/`)) {
		// `serveSystem` answers every failure itself, so nothing escapes this handler.
		return serveSystem(request, response, url, ctx, corsOrigin);
	}

	if (url.pathname.startsWith(`${JOBS_LANE_BASE}/`)) {
		// `serveJobs` answers every failure itself, so nothing escapes this handler.
		return serveJobs(request, response, url, ctx, corsOrigin);
	}

	if (
		url.pathname === REFERENCE_APP_BASE ||
		url.pathname.startsWith(`${REFERENCE_APP_BASE}/`)
	) {
		// Outside the guard: a browser loading html, scripts and stylesheets cannot attach `x-studio-token`.
		return serveAsset(request, response, url, ctx.referenceAssets);
	}

	if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
		// Answer api misses here, before the shell's SPA fallback returns html a client cannot parse.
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

	// The rest is the shell, unauthenticated for the same reason as `/reference/**`.
	return serveAsset(request, response, url, ctx.shellAssets);
};

// Far past any form payload; the cap stops a stuck client from buffering without end, it is not a security boundary.
const DOMAIN_BODY_LIMIT_BYTES = 64 * 1024;

// SQL is capped at 100_000 characters of up to 4 UTF-8 bytes each, so 512 KiB covers it plus json framing.
const DATABASE_BODY_LIMIT_BYTES = 512 * 1024;

const MUTATING_METHODS: Record<string, true> = {
	POST: true,
	PUT: true,
	DELETE: true,
};

const utf8 = new TextDecoder();

type BodyRead = { ok: true; text: string } | { ok: false; message: string };

// Content-length is checked first, but the stream is still counted because a chunked upload declares none.
// On refusal the stream is paused, not destroyed, so the caller's response flushes before the socket closes.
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
		// `close` guarantees settlement, because node emits `error` for an abandoned body only sometimes.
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
	const headers: Record<string, string> = {
		"content-type": "application/json",
	};
	// Echo the allowlisted origin on errors too, or the UI cannot read them.
	if (corsOrigin !== null) headers["access-control-allow-origin"] = corsOrigin;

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
	const mutating = MUTATING_METHODS[method] === true;

	// Refuse before reading the body, because a read-only answer does not depend on the payload.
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
		const body = await readBody(request, DOMAIN_BODY_LIMIT_BYTES, "domain");
		if (!body.ok) {
			// Close after the flush so the refusal reaches the client and the rest of the upload does not.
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
			try {
				payload = JSON.parse(body.text);
			} catch {
				// The parser's message quotes the bad bytes back, so send a fixed sentence.
				respond(
					response,
					DOMAIN_ERROR_STATUS.invalid_input,
					JSON.stringify({
						code: "invalid_input",
						message: "the request body is not valid json.",
					}),
					headers,
				);
				return;
			}
		}
		// An empty body stays `undefined`: DELETE sends none, and the route's schema refuses it with field names.
	}

	const result = await match.route.handle(url, payload);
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
	const headers: Record<string, string> = {
		"content-type": "application/json",
	};
	// Echo the allowlisted origin on errors too, or the UI cannot read them.
	if (corsOrigin !== null) headers["access-control-allow-origin"] = corsOrigin;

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
	const mutating = MUTATING_METHODS[method] === true;

	// Refuse before reading the body, because a read-only answer does not depend on the payload.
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
		const body = await readBody(request, DOMAIN_BODY_LIMIT_BYTES, "jobs");
		if (!body.ok) {
			// Close after the flush so the refusal reaches the client and the rest of the upload does not.
			jobsError(response, "invalid_input", body.message, {
				...headers,
				connection: "close",
			});
			response.on("finish", () => request.destroy?.());
			return;
		}
		if (body.text.trim() !== "") {
			try {
				payload = JSON.parse(body.text);
			} catch {
				// The parser's message quotes the bad bytes back, so send a fixed sentence.
				jobsError(
					response,
					"invalid_input",
					"the request body is not valid json.",
					headers,
				);
				return;
			}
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
	const headers: Record<string, string> = {
		"content-type": "application/json",
	};
	// Echo the allowlisted origin on errors too, or the UI cannot read them.
	if (corsOrigin !== null) headers["access-control-allow-origin"] = corsOrigin;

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

	// Registered before the stream opens, so a client that vanishes on the first frame still leaves the journal a promise.
	const settlement = Promise.withResolvers<void>();
	streamSettlement.set(response, settlement.promise);
	const settle: StreamSettler = (info) => {
		streamProgress.set(response, info);
		settlement.resolve();
	};
	await match.route.handle(request, response, url, corsOrigin, settle);
};

/** One issue is what a caller can act on; the rest repeat the same mistake. */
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
	// A closed tab cancels its run. Listen on the response: the request emits `close` once its body is read,
	// and the writableFinished check keeps a normal completion from cancelling.
	const closed = (): void => {
		if (response.writableFinished) return;
		void lane.cancel(runId);
	};
	response.on("close", closed);
	// Registered before the run starts, since the client can vanish the moment the body lands.
	const settled = Promise.withResolvers<void>();
	runSettlement.set(response, settled.promise);
	try {
		const result = await lane.query(parsed.data);
		// The journal line is written after this returns, so the count rides on the response, and only when nonzero.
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
		// Resolved only after the counts are set, so the deferred 499 line reads them.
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
	const headers: Record<string, string> = {
		"content-type": "application/json",
	};
	// Echo the allowlisted origin on errors too: the hosted UI cannot read a 401 body it is not allowed to see.
	if (corsOrigin !== null) headers["access-control-allow-origin"] = corsOrigin;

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

	// Not gated on readOnly: the lane refuses write documents with `read_only_connector` but still runs reads.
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
			// Close after the flush so the refusal reaches the client and the rest of the upload does not.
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
		// Built by branch, not a conditional spread, which `anti-slop/no-conditional-empty-object-spread` flags.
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
): Promise<unknown> => {
	if (url.pathname === `${REFERENCE_LANE_BASE}/versions`)
		return lane.versions();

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
	const headers: Record<string, string> = {
		"content-type": "application/json",
	};
	// Echo the allowlisted origin on errors too: the hosted UI cannot read a 401 body it is not allowed to see.
	if (corsOrigin !== null) headers["access-control-allow-origin"] = corsOrigin;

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

	// Node drops the body on a HEAD response itself, so GET and HEAD share one path.
	const asset = await assets.serve(url.pathname);
	respond(response, asset.status, asset.body, asset.headers);
};
