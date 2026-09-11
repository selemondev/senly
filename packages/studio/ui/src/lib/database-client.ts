import type * as z from "zod";

import {
	DATABASE_LANE_BASE,
	databaseErrorSchema,
	encodeRowsQuery,
	rowCountSchema,
	rowsPageSchema,
	schemaSnapshotSchema,
	UNARY_OPERATORS,
} from "../../../src/lanes/database/contract";
import type {
	DatabaseErrorCode,
	RowCount,
	RowsPage,
	RowsQuery,
	SchemaSnapshot,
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

	constructor(code: DatabaseErrorCode, message: string, status: number) {
		super(message);
		this.name = "DatabaseLaneError";
		this.code = code;
		this.status = status;
	}
}

export type DatabaseClient = {
	/** Same pairing identity the handshake key uses, so caches drop together. */
	id: string;
	fetchSchemaSnapshot(signal?: AbortSignal): Promise<SchemaSnapshot>;
	fetchRows(query: RowsQuery, signal?: AbortSignal): Promise<RowsPage>;
	/** Exact count for the query's table and filters; paging is irrelevant. */
	fetchRowCount(query: RowsQuery, signal?: AbortSignal): Promise<RowCount>;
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
	};
};
