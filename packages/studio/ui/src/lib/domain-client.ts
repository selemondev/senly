import type * as z from "zod";

import {
	customerDeletedSchema,
	customerDetailSchema,
	customerListSchema,
	customerSummarySchema,
	DOMAIN_LANE_BASE,
	domainErrorSchema,
	domainOverviewSchema,
	encodeCustomerListQuery,
} from "../../../src/lanes/domain/contract";
import type {
	CustomerCreateInput,
	CustomerDeleted,
	CustomerDetail,
	CustomerList,
	CustomerListQueryInput,
	CustomerSummary,
	CustomerUpdateInput,
	DomainErrorCode,
	DomainOverview,
} from "../../../src/lanes/domain/contract";
import { ConnectorError } from "./connector";
import type { ConnectorClient } from "./connector";
import type { Pairing } from "./pairing";

/**
 * Typed reads for the domain lane.
 *
 * Same discipline as `createDatabaseClient`: every response is parsed here so
 * no screen ever touches a raw payload, transport failures stay
 * `ConnectorError` (the shell already has recovery screens for those), and a
 * non-2xx `{ code, message }` body becomes a `DomainLaneError` the pages
 * branch on — an unknown customer is a different screen from a lane that
 * cannot read the instance at all.
 *
 * Reads go straight to the lane. Writes go to the lane's write routes, which
 * do not touch the adapter either: they call the SDK's own callables, so
 * validation, events, webhook fan-out and ledger writes all fire exactly as
 * they do for an API request.
 */
export class DomainLaneError extends Error {
	readonly code: DomainErrorCode;
	readonly status: number;

	constructor(code: DomainErrorCode, message: string, status: number) {
		super(message);
		this.name = "DomainLaneError";
		this.code = code;
		this.status = status;
	}
}

export type DomainClient = {
	/** Same pairing identity the handshake key uses, so caches drop together. */
	id: string;
	fetchOverview(signal?: AbortSignal): Promise<DomainOverview>;
	fetchCustomers(
		query: CustomerListQueryInput,
		signal?: AbortSignal,
	): Promise<CustomerList>;
	fetchCustomer(id: string, signal?: AbortSignal): Promise<CustomerDetail>;
	createCustomer(
		input: CustomerCreateInput,
		signal?: AbortSignal,
	): Promise<CustomerSummary>;
	updateCustomer(
		id: string,
		input: CustomerUpdateInput,
		signal?: AbortSignal,
	): Promise<CustomerSummary>;
	deleteCustomer(id: string, signal?: AbortSignal): Promise<CustomerDeleted>;
};

export const createDomainClient = (
	client: ConnectorClient,
	pairing: Pairing,
): DomainClient => {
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
		const parsed = domainErrorSchema.safeParse(body);
		if (parsed.success) {
			throw new DomainLaneError(
				parsed.data.code,
				parsed.data.message,
				response.status,
			);
		}
		// The connector's origin guard answers `{ error }` and the lane answers
		// `{ code, message }` — and both can be a 403, because a read-only lane
		// refuses a write with one. The envelope decides, not the status.
		if (response.status === 403) {
			throw new ConnectorError(
				"forbidden",
				"The connector rejected this page's origin.",
				403,
			);
		}
		throw new ConnectorError(
			"protocol",
			`Connector returned ${response.status} for ${path}.`,
			response.status,
		);
	};

	/** A write's verb and payload. Absent for the reads, which stay GETs. */
	type Write = { method: "POST" | "PUT" | "DELETE"; body?: unknown };

	const request = async <T>(
		path: string,
		schema: z.ZodType<T>,
		signal: AbortSignal | undefined,
		write?: Write,
	): Promise<T> => {
		const headers: Record<string, string> = {
			"x-studio-token": pairing.token,
		};
		// Only a request that carries one: a DELETE with a content-type header
		// and no body is a request the connector has to guess about.
		if (write?.body !== undefined) headers["content-type"] = "application/json";

		let response: Response;
		try {
			response = await fetch(`${client.baseUrl}${path}`, {
				method: write?.method ?? "GET",
				headers,
				body:
					write?.body === undefined ? undefined : JSON.stringify(write.body),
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
		if (!response.ok) return laneError(response, path);

		const parsed = schema.safeParse(await response.json());
		if (!parsed.success) {
			throw new ConnectorError(
				"protocol",
				`The connector's ${path} response did not match the domain lane contract.`,
			);
		}
		return parsed.data;
	};

	return {
		id: client.id,
		fetchOverview: (signal) =>
			request(`${DOMAIN_LANE_BASE}/overview`, domainOverviewSchema, signal),
		fetchCustomers: (query, signal) => {
			const encoded = encodeCustomerListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/customers${encoded === "" ? "" : `?${encoded}`}`,
				customerListSchema,
				signal,
			);
		},
		fetchCustomer: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/customers/${encodeURIComponent(id)}`,
				customerDetailSchema,
				signal,
			),
		createCustomer: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/customers`, customerSummarySchema, signal, {
				method: "POST",
				body: input,
			}),
		updateCustomer: (id, input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/customers/${encodeURIComponent(id)}`,
				customerSummarySchema,
				signal,
				{ method: "PUT", body: input },
			),
		deleteCustomer: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/customers/${encodeURIComponent(id)}`,
				customerDeletedSchema,
				signal,
				{ method: "DELETE" },
			),
	};
};
