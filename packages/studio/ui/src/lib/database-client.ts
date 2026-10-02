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

/** The lane's `{ code, message }` error body, so the explorer can explain why a read failed instead of showing a driver message. */
export class DatabaseLaneError extends Error {
	readonly code: DatabaseErrorCode;
	readonly status: number;
	/** Set only when a `confirmation_required` reply carried a preview; the confirm sheet opens on it. */
	readonly preview: WritePreview | undefined;
	/** Statements that answered before a console run died mid-document; `undefined` when nothing ran. */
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
	/** A write runs only with the `confirmationToken` a `confirmation_required` reply issued for the same document. */
	runQuery(request: QueryRequest, signal?: AbortSignal): Promise<QueryResult>;
	cancelQuery(runId: string, signal?: AbortSignal): Promise<CancelResult>;
};

/** The count route reads only the table and filters, so paging and ordering are not sent. */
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

/** The console's `write_statement` is also a 403, so only a 403 without the lane envelope is the origin gate. */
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
			// Validated before sending so an over-long or empty draft fails without a round trip.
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
