import { createServer } from "node:http";
import type {
	IncomingHttpHeaders,
	IncomingMessage,
	ServerResponse,
} from "node:http";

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
import { createStudioGuard, studioOriginAllowlist } from "./security";
import type { StudioGuard } from "./security";
import { renderShellPage } from "./shell";
import { createShellAssets } from "./shell-bundle";
import type { ShellAssets } from "./shell-bundle";
import { createReferenceAssets } from "./static";
import type { ReferenceAssets, StaticAssets } from "./static";

export { buildHandshake } from "./handshake";
export type { HandshakeInfo } from "./handshake";

const CORS_HEADERS = {
	"access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
	"access-control-allow-headers": "content-type, x-studio-token",
	"access-control-allow-private-network": "true",
	"access-control-max-age": "86400",
} as const;

export const startStudioConnector = async (options: {
	port: number;
	token: string;
	handshake: HandshakeInfo;
	/** Absent when the connector runs without a readable database. */
	database?: DatabaseLane | undefined;
	/** Absent when the instance's context could not be reached. */
	reference?: ReferenceLane | undefined;
	/**
	 * Hosting for the reference SPA's built bundle. Defaults to the bundle
	 * shipped beside this package, which answers with an actionable message
	 * when it has not been built yet.
	 */
	referenceAssets?: ReferenceAssets | undefined;
	/**
	 * Root of the studio shell's built bundle, served at the connector's
	 * root path. Defaults to the bundle shipped beside this package, and
	 * falls back to the environment-banner page until it has been built.
	 * A path rather than a whole mount, because the page it falls back to is
	 * always this connector's own banner shell.
	 */
	shellRoot?: string | undefined;
	/** Absent when the instance's context could not be reached. */
	domain?: DomainRoute[] | undefined;
	/** Absent when no system lane was built; system paths answer 501. */
	system?: { routes: SystemRoute[] } | undefined;
	/**
	 * Append-only record of every rpc this connector answers. Absent in the
	 * suites that boot a bare connector; `launchStudio` always supplies one.
	 */
	journal?: RpcJournal | undefined;
}): Promise<{ url: string; stop(): Promise<void> }> => {
	const allowedOrigins = studioOriginAllowlist(options.port);
	// Built once at boot, not per request: the guard, the banner page and both
	// asset mounts are fixed for the life of this connector.
	const ctx: HandleContext = {
		guard: createStudioGuard(options.token, allowedOrigins),
		allowedOrigins,
		handshake: options.handshake,
		database: options.database ?? null,
		domain: options.domain ?? null,
		system: options.system?.routes ?? null,
		journal: options.journal ?? null,
		reference: options.reference ?? null,
		referenceAssets: options.referenceAssets ?? createReferenceAssets(),
		shellAssets: createShellAssets({
			root: options.shellRoot,
			shellHtml: renderShellPage(options.handshake),
		}),
	};

	const server = createServer((request, response) => {
		handle(request, response, ctx);
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, "127.0.0.1", () => resolve());
	});

	// Report the port the socket actually bound, not the one requested: port
	// 0 means "any free port", which is how tests avoid racing each other for
	// the eleven-port studio range. For a real run the two are identical.
	const address = server.address();
	const boundPort =
		address !== null && typeof address === "object"
			? address.port
			: options.port;

	const closeServer = (): Promise<void> =>
		new Promise<void>((resolve, reject) => {
			server.closeAllConnections?.();
			// Bun's closeAllConnections also tears down the listener, so
			// a follow-up close() would reject with ERR_SERVER_NOT_RUNNING.
			if (!server.listening) {
				resolve();
				return;
			}
			server.close((error) =>
				error === undefined ? resolve() : reject(error),
			);
		});

	return {
		url: `http://127.0.0.1:${boundPort}`,
		stop: async () => {
			await closeServer();
			// The lane owns the driver handle it opened for this run.
			await options.database?.close();
			// Let the last entries land before the process can exit.
			await options.journal?.flush();
		},
	};
};

type HandleContext = {
	guard: StudioGuard;
	allowedOrigins: string[];
	shellAssets: ShellAssets;
	handshake: HandshakeInfo;
	database: DatabaseLane | null;
	domain: DomainRoute[] | null;
	system: SystemRoute[] | null;
	journal: RpcJournal | null;
	reference: ReferenceLane | null;
	referenceAssets: ReferenceAssets;
};

const headerGet = (
	headers: IncomingHttpHeaders,
	name: string,
): string | null => {
	const value = headers[name.toLowerCase()];
	if (value === undefined) return null;
	return Array.isArray(value) ? value.join(", ") : value;
};

const respond = (
	response: ServerResponse,
	status: number,
	body: string | Uint8Array,
	headers: Record<string, string>,
): void => {
	response.writeHead(status, headers);
	response.end(body);
};

/**
 * What a console query run changed, for the journal line alone: counts of
 * write statements, never the sql or the token. Keyed by the response
 * because that is the one object both halves hold — the run's outcome sets
 * it below, the response's end-event reads it in the journal hook — and a
 * `WeakMap` entry dies with the response it names.
 */
type DatabaseWriteProgress = Pick<RpcJournalEntry, "writeCount" | "applied">;

const writeProgress = new WeakMap<ServerResponse, DatabaseWriteProgress>();

/**
 * The same run's settlement, keyed the same way: `runConsole` registers the
 * promise in the synchronous block that starts the run and resolves it in
 * its `finally`, once the counts are in. The journal hook's abandonment
 * path waits on it before writing the 499 — the client's socket can die
 * mid-run, and a line latched that early would predate the outcome it
 * exists to record.
 */
const runSettlement = new WeakMap<ServerResponse, Promise<void>>();

/**
 * What a stream delivered, for the journal line alone: how long it stayed
 * open and how many frames left, never any frame's text. Keyed by the
 * response for the same reason the console counts above are.
 */
type StreamProgress = Pick<RpcJournalEntry, "streamMs" | "events">;

const streamProgress = new WeakMap<ServerResponse, StreamProgress>();

/**
 * The stream's settlement, keyed the same way: `serveSystem` registers the
 * promise in the synchronous block that starts the stream, and the settle
 * callback the lane calls exactly once resolves it, after the counts are
 * in. A stream's client hang-up is its normal end, so the journal hook
 * waits on it to write the 200 with counts rather than a 499 — the counts
 * arrive moments after the socket dies, and a line latched that early
 * would record nothing.
 */
const streamSettlement = new WeakMap<ServerResponse, Promise<void>>();

/**
 * Name the rpc a request is asking for, before anything dispatches.
 *
 * `null` means "not an rpc": the shell html, its hashed assets and the
 * reference spa are static files, and journaling them would bury the audit
 * trail in noise. A path INSIDE a lane prefix that matches no route is still
 * an rpc — it journals with op `unknown`, because a 404 storm against the
 * domain lane is exactly the thing you want a record of.
 */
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
		// The journal must name the op the request actually asked for, so the
		// method goes into the match: a path that answers another verb is not
		// this request's op, and neither a 404 nor a 405 has one at all.
		const matched =
			routes === null ? null : matchDomainRoute(routes, url, method);
		return {
			lane: "domain",
			op: matched !== null && matched.ok ? matched.route.op : "unknown",
		};
	}
	if (url.pathname.startsWith(`${SYSTEM_LANE_BASE}/`)) {
		// The domain branch's discipline, copied: the op is the stream the
		// request actually named, and an unknown path or a wrong verb has
		// none at all.
		const matched =
			systemRoutes === null
				? null
				: resolveSystemRoute(systemRoutes, url, method);
		return {
			lane: "system",
			op: matched !== null && matched.ok ? matched.route.op : "unknown",
		};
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

const handle = (
	request: IncomingMessage,
	response: ServerResponse,
	ctx: HandleContext,
): void => {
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

	// One hook for every lane, above every branch: a lane that has to
	// remember to journal is a hole the next route leaves open.
	const rpc = classifyRpc(request.method ?? "GET", url, ctx.domain, ctx.system);
	const journal = ctx.journal;
	if (rpc !== null && journal !== null) {
		// Recorded when the response ends, not here: the status code is the
		// outcome, and it is not known until the lane has answered. The
		// OPTIONS preflight returned above — a preflight is not an rpc.
		// The entry is transport-level, and for the console that is the whole
		// decision, in both directions. `database.query` records THAT a run
		// happened and how it ended — 200, 403 `write_statement`, 499
		// `cancelled` — and never the sql. A read-only console does nothing to
		// the instance, so the transport fact is the complete fact; statement
		// text is content, and a `where email = '…'` typed into the editor
		// would land in an append-only file that nothing rotates and nothing
		// expires, sized (journal.ts) for one line per rpc. A hash was
		// considered and rejected: it buys "the same unknown query ran 40
		// times", which nothing reads, for a new field on a shape four lanes
		// share. The DML phase kept the reservation: a write run appends
		// `writeCount` — and a run that died mid-document `applied` — counts
		// an operator can act on, with no text to reconstruct what changed.
		// A count answers "how much"; it cannot answer "what", and that gap
		// is the point.
		//
		// `finish` alone would be a hole the caller chooses: it fires only
		// once the answer has been fully written, so a client that opens a
		// run and then destroys its socket executes a statement against the
		// developer's database and leaves no line behind. `close` is the
		// event this file already uses for abandonment (`runConsole`), and an
		// abandoned run ends the way the lane says a cancelled one does, 499.
		// Both events fire on a normal answer, so the entry is latched to the
		// first of them.
		//
		// But `close` can fire while the run is still executing, and a line
		// latched that early would predate the outcome it exists to record —
		// an abandoned write run would read as "applied nothing" even when
		// the instance kept half the document. So the abandonment path waits
		// for the run's settlement before it writes. The wait is bounded
		// twice over: the same `close` already issued the run's cancel
		// (`runConsole`), and statement_timeout backstops a run that ignores
		// it. A delivered answer still journals at `finish`, undelayed — its
		// counts arrived before the response ended.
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
				// Only a console query response ever carries write progress and
				// only a stream ever carried stream counts, so each map's
				// presence is the whole gate — every other line, reads included,
				// keeps the exact shape it always had.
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
			// A stream's client hang-up is its normal end, so it journals as a
			// 200 with counts, never a 499: the settlement resolves once the
			// lane has counted its frames. A death before any stream opened —
			// no settlement — keeps the console's 499 discipline below.
			const stream = streamSettlement.get(response);
			if (stream !== undefined) {
				void stream.then(() => record(200));
				return;
			}
			record(499, runSettlement.get(response));
		});
	}

	// `/` is NOT handled here: it is the shell bundle's index, served by the
	// root static mount at the bottom of this function.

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
		// The lane reads asynchronously; `serveDatabase` owns the response and
		// answers every failure itself, so nothing can escape this handler.
		void serveDatabase(request, response, url, ctx, corsOrigin);
		return;
	}

	if (
		url.pathname === `${REFERENCE_LANE_BASE}/versions` ||
		url.pathname === `${REFERENCE_LANE_BASE}/schema`
	) {
		// Generation is asynchronous; `serveReference` owns the response and
		// answers every failure itself, so nothing can escape this handler.
		void serveReference(request, response, url, ctx, corsOrigin);
		return;
	}

	if (
		url.pathname === DOMAIN_LANE_BASE ||
		url.pathname.startsWith(`${DOMAIN_LANE_BASE}/`)
	) {
		// The lane owns its own url shapes, query parsing and error
		// translation; `serveDomain` matches the request against its route
		// table and answers every failure itself.
		void serveDomain(request, response, url, ctx, corsOrigin);
		return;
	}

	if (url.pathname.startsWith(`${SYSTEM_LANE_BASE}/`)) {
		// The lane owns its two exact stream paths under this prefix, their
		// query parsing and their streams' lifecycle; `serveSystem` matches
		// the request against its route table and answers every failure
		// itself, so nothing can escape this handler.
		void serveSystem(request, response, url, ctx, corsOrigin);
		return;
	}

	if (
		url.pathname === REFERENCE_APP_BASE ||
		url.pathname.startsWith(`${REFERENCE_APP_BASE}/`)
	) {
		// Intentionally OUTSIDE the guard: a browser loading html, scripts and
		// stylesheets cannot attach `x-studio-token`, so a token check here
		// would only stop the reference from ever loading. The bundle is the
		// same public asset every install ships; the token guard stays on the
		// `/api/studio/**` lanes, which is what exposes instance data.
		void serveAsset(request, response, url, ctx.referenceAssets);
		return;
	}

	if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
		// Api traffic bottoms out BEFORE the root mount: the shell's SPA
		// fallback answers html for any unmatched path, and a client fetching
		// a route that does not exist has to read a json 404 rather than a
		// page it cannot parse.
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

	// Everything left is the shell: `/`, its hashed assets, and its client
	// routes. Unauthenticated for the same reason `/reference/**` is — a
	// browser loading a document cannot attach `x-studio-token`.
	void serveAsset(request, response, url, ctx.shellAssets);
};

/**
 * How much request body the domain lane accepts.
 *
 * A customer payload is a few hundred bytes; the only field with no natural
 * bound is `metadata`, and 64 KiB of it is already far past anything a form
 * produces. The cap is not a security boundary — the connector is loopback and
 * token-guarded — it is what stops a stuck or malformed client from making the
 * connector buffer without end.
 */
const DOMAIN_BODY_LIMIT_BYTES = 64 * 1024;

/**
 * How much request body the database lane accepts.
 *
 * `QUERY_SQL_MAX_CHARS` is 100_000 *characters*, and UTF-8 spends up to four
 * bytes on one, so a byte cap under 400 KB would refuse a document the wire
 * contract calls valid. 512 KiB covers that worst case plus json framing. Like
 * the domain lane's cap this is not a security boundary — the connector is
 * loopback and token-guarded — it is what stops a stuck client from making the
 * connector buffer without end.
 */
const DATABASE_BODY_LIMIT_BYTES = 512 * 1024;

/** The verbs that carry a body and change state; absent keys are reads. */
const MUTATING_METHODS: Record<string, true> = {
	POST: true,
	PUT: true,
	DELETE: true,
};

type BodyRead = { ok: true; text: string } | { ok: false; message: string };

/**
 * Read a request body, refusing anything past `limit`.
 *
 * `content-length` is checked first so the ordinary oversize case costs zero
 * bytes read; the streaming count is still enforced, because a chunked upload
 * declares no length. On refusal the stream is paused rather than destroyed —
 * the caller answers first and destroys the socket once the response has
 * flushed, or the client reads a connection reset instead of the reason.
 */
const readBody = (
	request: IncomingMessage,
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
				request.pause();
				settle({ ok: false, message: tooLarge });
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () =>
			settle({ ok: true, text: Buffer.concat(chunks).toString("utf8") }),
		);
		request.on("error", () =>
			settle({ ok: false, message: "the request body could not be read." }),
		);
		// `close` is the settlement guarantee; `error` is not. A client that
		// half-sends a body and drops the socket is only reported as an error
		// because node's abort path destroys the request with a reset
		// exception and emits it when a listener happens to be attached —
		// version-dependent courtesy, where `close` is the stream's own
		// contract. An unsettled promise strands the awaiting handler and
		// holds every buffered chunk, up to `limit` bytes per abandoned
		// request. `end` and `error` both precede `close`, so this settles
		// only what neither of them saw.
		request.on("close", () =>
			settle({ ok: false, message: "the request body could not be read." }),
		);
	});
};

/**
 * Answer a domain-lane request. The lane's route table owns path matching,
 * query parsing, payload validation and error mapping, so this owns the four
 * things only the connector can: the guard, the read-only refusal, reading the
 * request body, and serializing what the route returns.
 */
const serveDomain = async (
	request: IncomingMessage,
	response: ServerResponse,
	url: URL,
	ctx: HandleContext,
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

	// Before the body is read and before any callable runs: a read-only
	// connector's answer does not depend on what was sent, and a payload it
	// will not act on is not worth buffering.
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
			// The path exists; the verb does not. Distinct from the 404 below,
			// and the `allow` header is what says so without a doc.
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
			// `connection: close` plus a destroy after the flush: the refusal
			// has to reach the client, and the rest of the upload must not.
			respond(
				response,
				DOMAIN_ERROR_STATUS.invalid_input,
				JSON.stringify({ code: "invalid_input", message: body.message }),
				{ ...headers, connection: "close" },
			);
			response.on("finish", () => request.destroy());
			return;
		}

		if (body.text.trim() !== "") {
			try {
				payload = JSON.parse(body.text);
			} catch {
				// The parser's own message quotes the offending bytes back;
				// what the caller needs is which of the two mistakes they made.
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
		// An empty body stays `undefined`: DELETE sends none, and for the
		// other two the route's own schema is what refuses it, with the field
		// names a form can use.
	}

	const result = await match.route.handle(url, payload);
	respond(response, result.status, JSON.stringify(result.body), headers);
};

/**
 * Answer a system-lane request: one of the two SSE tails. The lane owns
 * its route table, its query parsing and its stream lifecycle, so this
 * owns only what the connector can: the guard, the absent-lane refusal,
 * the 404/405 translation, and the settlement bridge the journal hook
 * waits on.
 */
const serveSystem = async (
	request: IncomingMessage,
	response: ServerResponse,
	url: URL,
	ctx: HandleContext,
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
			// The path exists; the verb does not. The `allow` header is what
			// says so without a doc.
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

	// The settlement is registered before the stream opens, not when it
	// settles: a client that vanishes on the first frame still leaves the
	// journal hook a promise to wait on — the same discipline the console
	// run's settlement follows.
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

/**
 * Answer a console request. The lane owns the run, its cancellation and its
 * error codes; this owns only the two things the connector can: decoding the
 * body, and tying an abandoned request to a cancel.
 */
const runConsole = async (
	lane: DatabaseLane,
	response: ServerResponse,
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
	// A closed tab must not leave a statement running: losing the client is
	// the same signal the cancel button sends.
	//
	// The RESPONSE carries that signal, not the request. Since node 16 an
	// `IncomingMessage` emits `close` once its body has been read, and
	// `readBody` resolves a promise from the `end` handler — so by the time
	// this line runs the request has already closed, and a listener added
	// here never fires at all. Measured, not reasoned: an abandoned run went
	// uncancelled, silently, which is the opposite of what the listener was
	// there for. A `ServerResponse` closing with `writableFinished` false is
	// the narrow event meant here — the client went away before the answer
	// was written — and the guard is what keeps a normal completion from
	// cancelling the run it has just answered.
	const closed = (): void => {
		if (response.writableFinished) return;
		void lane.cancel(runId);
	};
	response.on("close", closed);
	// Registered in the same synchronous block that starts the run: the
	// client can vanish the moment the body lands, and the journal's
	// abandonment path needs something to wait on from that instant.
	const settled = Promise.withResolvers<void>();
	runSettlement.set(response, settled.promise);
	try {
		const result = await lane.query(parsed.data);
		// The journal line is written when this response ends, which is after
		// this return — so the count travels on the response itself, and only
		// when there is one: a read run's line keeps its pre-write shape.
		if ("statements" in result) {
			const writes = result.statements.filter(
				(statement) => statement.kind === "write",
			).length;
			if (writes > 0) writeProgress.set(response, { writeCount: writes });
		}
		return result;
	} catch (error) {
		// A run that died mid-document leaves the journal the count of writes
		// the instance already kept — the fact the error's partial results
		// carry, and the only one an operator can act on.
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
		// Resolved only now, with the counts the try/catch just wrote, so
		// the journal's deferred 499 line reads them.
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
	request: IncomingMessage,
	response: ServerResponse,
	url: URL,
	ctx: HandleContext,
	corsOrigin: string | null,
): Promise<void> => {
	const headers: Record<string, string> = {
		"content-type": "application/json",
	};
	// Echo the allowlisted origin on every answer, errors included: the hosted
	// UI cannot read a 401 body it is not allowed to see.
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

	// The console is the lane's only POST surface: everything else is a read,
	// and the read paths stay GET-only exactly as before. Deliberately NOT
	// gated on `handshake.readOnly`: since the DML phase the console does
	// write, and the refusal belongs to the one place that knows the
	// document — the lane answers a write document from a read-only
	// connector with `read_only_connector`, while a read still runs, which
	// a gate here would have taken away.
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
			// `connection: close` plus a destroy after the flush: the refusal has
			// to reach the client, and the rest of the upload must not.
			respond(
				response,
				DATABASE_ERROR_STATUS.invalid_query,
				JSON.stringify({ code: "invalid_query", message: body.message }),
				{ ...headers, connection: "close" },
			);
			response.on("finish", () => request.destroy());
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
		// `statement` rides along only when the failure belongs to one, so the
		// editor can underline it; `preview` when the refusal is the write
		// handshake's first step, so the confirm sheet can open; `statements`
		// when a run died mid-document, so what the instance kept is not a
		// mystery. Built by branch rather than a conditional spread, which
		// `anti-slop/no-conditional-empty-object-spread` flags.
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
	request: IncomingMessage,
	response: ServerResponse,
	url: URL,
	ctx: HandleContext,
	corsOrigin: string | null,
): Promise<void> => {
	const headers: Record<string, string> = {
		"content-type": "application/json",
	};
	// Echo the allowlisted origin on every answer, errors included: the hosted
	// UI cannot read a 401 body it is not allowed to see.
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

/** Answers for both static mounts: the shell at `/` and `/reference/`. */
const serveAsset = async (
	request: IncomingMessage,
	response: ServerResponse,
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

	// node drops the body itself on a HEAD response while keeping the headers,
	// so GET and HEAD share one path here.
	const asset = await assets.serve(url.pathname);
	respond(response, asset.status, asset.body, asset.headers);
};
