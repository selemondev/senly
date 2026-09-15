import type * as z from "zod";

import {
	cancelResultSchema,
	DATABASE_LANE_BASE,
	databaseErrorSchema,
	encodeRowsQuery,
	queryRequestSchema,
	queryResultSchema,
	rowCountSchema,
	rowsPageSchema,
	schemaSnapshotSchema,
	UNARY_OPERATORS,
} from "../../../src/lanes/database/contract";
import type {
	CancelResult,
	DatabaseErrorCode,
	QueryRequest,
	QueryResult,
	RowCount,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
	StatementResult,
	WritePreview,
} from "../../../src/lanes/database/contract";
import { ConnectorError } from "./connector";
import type { ConnectorClient } from "./connector";
import type { Pairing } from "./pairing";

/**
 * Typed reads for the database lane.
 *
 * This mirrors `createConnectorClient`'s discipline — every response is
 * parsed here so no caller ever handles a raw payload, and transport-level
 * failures keep surfacing as `ConnectorError` so the shell's recovery screens
 * still apply. What it adds is the lane's own error envelope: a non-2xx
 * `{ code, message }` body becomes a `DatabaseLaneError`, which the explorer
 * branches on to explain *why* a read is impossible (an adapter factory left
 * no driver behind, say) instead of showing a driver message.
 *
 * It takes the connector client rather than extending it: `ConnectorClient`
 * is the handshake's shape, and the lane needs the pairing token that the
 * client deliberately does not expose.
 */
export class DatabaseLaneError extends Error {
	readonly code: DatabaseErrorCode;
	readonly status: number;
	/**
	 * The preview a `confirmation_required` reply carried, when it did. The
	 * confirm sheet opens on this rather than on the error panel; every
	 * other code, and a confirmation with no preview to show, leaves it
	 * `undefined`.
	 */
	readonly preview: WritePreview | undefined;
	/**
	 * The statements that had already answered when a run died
	 * mid-document — reads and writes, in document order, exactly as they
	 * would have sat in a whole run's result. Only a console run's death
	 * carries them; a refusal that executed nothing leaves `undefined`.
	 */
	readonly statements: StatementResult[] | undefined;

	constructor(
		code: DatabaseErrorCode,
		message: string,
		status: number,
		preview?: WritePreview,
		statements?: StatementResult[],
	) {
		super(message);
		this.name = "DatabaseLaneError";
		this.code = code;
		this.status = status;
		this.preview = preview;
		this.statements = statements;
	}
}

export type DatabaseClient = {
	/** Same pairing identity the handshake key uses, so caches drop together. */
	id: string;
	fetchSchemaSnapshot(signal?: AbortSignal): Promise<SchemaSnapshot>;
	fetchRows(query: RowsQuery, signal?: AbortSignal): Promise<RowsPage>;
	/** Exact count for the query's table and filters; paging is irrelevant. */
	fetchRowCount(query: RowsQuery, signal?: AbortSignal): Promise<RowCount>;
	/**
	 * Reads run inside the lane's read-only transaction; a write runs only
	 * behind the `confirmationToken` a `confirmation_required` reply issued
	 * for the same document, which `runQuery` passes through untouched.
	 */
	runQuery(request: QueryRequest, signal?: AbortSignal): Promise<QueryResult>;
	/** Asks the connector to cancel the run it is holding under this id. */
	cancelQuery(runId: string, signal?: AbortSignal): Promise<CancelResult>;
};

/**
 * The count route reads only the table and the filters, so the paging and
 * ordering parts of the query are dropped rather than sent and ignored.
 */
const encodeCountQuery = (query: RowsQuery): string => {
	const params = new URLSearchParams();
	params.set("table", query.table);
	params.set("schema", query.schema);
	for (const filter of query.filters) {
		const value = UNARY_OPERATORS.includes(filter.operator)
			? ""
			: (filter.value ?? "");
		params.append("filter", `${filter.column}:${filter.operator}:${value}`);
	}
	return params.toString();
};

/**
 * A 403 is the origin gate unless it carries the lane's own envelope: the
 * console's `write_statement` is a 403 too, and the two need different
 * recovery screens.
 */
const isLaneError = async (response: Response): Promise<boolean> => {
	try {
		return databaseErrorSchema.safeParse(await response.json()).success;
	} catch {
		return false;
	}
};

export const createDatabaseClient = (
	client: ConnectorClient,
	pairing: Pairing,
): DatabaseClient => {
	const laneError = async (
		response: Response,
		path: string,
	): Promise<never> => {
		let body: unknown = null;
		try {
			body = await response.json();
		} catch {
			// A non-JSON error body is a protocol failure, handled below.
		}
		const parsed = databaseErrorSchema.safeParse(body);
		if (parsed.success) {
			throw new DatabaseLaneError(
				parsed.data.code,
				parsed.data.message,
				response.status,
				parsed.data.preview,
				parsed.data.statements,
			);
		}
		throw new ConnectorError(
			"protocol",
			`Connector returned ${response.status} for ${path}.`,
			response.status,
		);
	};

	const request = async <T>(
		path: string,
		schema: z.ZodType<T>,
		signal: AbortSignal | undefined,
	): Promise<T> => {
		let response: Response;
		try {
			response = await fetch(`${client.baseUrl}${path}`, {
				headers: { "x-studio-token": pairing.token },
				signal,
			});
		} catch (error) {
			if (error instanceof DOMException && error.name === "AbortError")
				throw error;
			throw new ConnectorError(
				"unreachable",
				`No connector answered at ${client.target}.`,
			);
		}

		// The dev proxy answers 599 when the connector refused the connection.
		if (import.meta.env.DEV && response.status === 599) {
			throw new ConnectorError(
				"unreachable",
				`No connector answered at ${client.target}.`,
			);
		}
		if (response.status === 401) {
			throw new ConnectorError(
				"unauthorized",
				"The connector rejected the pairing token.",
				401,
			);
		}
		if (response.status === 403) {
			throw new ConnectorError(
				"forbidden",
				"The connector rejected this page's origin.",
				403,
			);
		}
		if (!response.ok) return laneError(response, path);

		const parsed = schema.safeParse(await response.json());
		if (!parsed.success) {
			throw new ConnectorError(
				"protocol",
				`The connector's ${path} response did not match the database lane contract.`,
			);
		}
		return parsed.data;
	};

	const post = async <T>(
		path: string,
		body: unknown,
		schema: z.ZodType<T>,
		signal: AbortSignal | undefined,
	): Promise<T> => {
		let response: Response;
		try {
			response = await fetch(`${client.baseUrl}${path}`, {
				method: "POST",
				headers: {
					"x-studio-token": pairing.token,
					"content-type": "application/json",
				},
				body: JSON.stringify(body),
				signal,
			});
		} catch (error) {
			if (error instanceof DOMException && error.name === "AbortError")
				throw error;
			throw new ConnectorError(
				"unreachable",
				`No connector answered at ${client.target}.`,
			);
		}

		// The dev proxy answers 599 when the connector refused the connection.
		if (import.meta.env.DEV && response.status === 599) {
			throw new ConnectorError(
				"unreachable",
				`No connector answered at ${client.target}.`,
			);
		}
		if (response.status === 401) {
			throw new ConnectorError(
				"unauthorized",
				"The connector rejected the pairing token.",
				401,
			);
		}
		if (response.status === 403 && !(await isLaneError(response.clone()))) {
			throw new ConnectorError(
				"forbidden",
				"The connector rejected this page's origin.",
				403,
			);
		}
		if (!response.ok) return laneError(response, path);

		const parsed = schema.safeParse(await response.json());
		if (!parsed.success) {
			throw new ConnectorError(
				"protocol",
				`The connector's ${path} response did not match the database lane contract.`,
			);
		}
		return parsed.data;
	};

	return {
		id: client.id,
		fetchSchemaSnapshot: (signal) =>
			request(`${DATABASE_LANE_BASE}/schema`, schemaSnapshotSchema, signal),
		fetchRows: (query, signal) =>
			request(
				`${DATABASE_LANE_BASE}/rows?${encodeRowsQuery(query)}`,
				rowsPageSchema,
				signal,
			),
		fetchRowCount: (query, signal) =>
			request(
				`${DATABASE_LANE_BASE}/count?${encodeCountQuery(query)}`,
				rowCountSchema,
				signal,
			),
		runQuery: (input, signal) => {
			// The contract validates before the wire, so an over-long or
			// empty draft is refused here in the lane's own vocabulary
			// rather than after a pointless round trip.
			const parsed = queryRequestSchema.safeParse(input);
			if (!parsed.success) {
				return Promise.reject(
					new DatabaseLaneError(
						"invalid_query",
						"This query is longer than the console accepts.",
						400,
					),
				);
			}
			return post(
				`${DATABASE_LANE_BASE}/query`,
				parsed.data,
				queryResultSchema,
				signal,
			);
		},
		cancelQuery: (runId, signal) =>
			post(
				`${DATABASE_LANE_BASE}/cancel`,
				{ runId },
				cancelResultSchema,
				signal,
			),
	};
};
