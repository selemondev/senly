import * as z from "zod";

import type { Pairing } from "./pairing";

export const PROTOCOL_VERSION = "1.0";

export const handshakeSchema = z.object({
	connectorVersion: z.string(),
	protocolVersion: z.literal(PROTOCOL_VERSION),
	apiVersion: z.string(),
	appName: z.string(),
	environment: z.enum(["development", "test", "production"]),
	readOnly: z.boolean(),
});

export type Handshake = z.infer<typeof handshakeSchema>;

// Each kind gets its own recovery screen; `unauthorized` usually means a stale token, which the connector rotates every run.
// A schema because the console's run trail parses the kind back out of `localStorage`.
export const connectorFailureKindSchema = z.enum([
	"unreachable",
	"unauthorized",
	"forbidden",
	"protocol",
]);

export type ConnectorFailureKind = z.infer<typeof connectorFailureKindSchema>;

export class ConnectorError extends Error {
	readonly kind: ConnectorFailureKind;
	readonly status: number | null;

	constructor(kind: ConnectorFailureKind, message: string, status?: number) {
		super(message);
		this.name = "ConnectorError";
		this.kind = kind;
		this.status = status ?? null;
	}
}

// Dev requests go through Vite's same-origin proxy so the browser never treats them as local-network requests.
export const connectorBaseUrl = (port: number): string =>
	import.meta.env.DEV ? "/connector" : connectorTarget(port);

export const connectorTarget = (port: number): string =>
	`http://127.0.0.1:${port}`;

export type ConnectorClient = {
	/** A token prefix tells pairings apart without spreading the credential through query keys and devtools. */
	id: string;
	/** URL prefix requests are sent to (a dev proxy path in development). */
	baseUrl: string;
	/** The connector's own address, for display. */
	target: string;
	handshake(signal?: AbortSignal): Promise<Handshake>;
};

export const createConnectorClient = (pairing: Pairing): ConnectorClient => {
	const baseUrl = connectorBaseUrl(pairing.port);
	const target = connectorTarget(pairing.port);
	const id = `${pairing.port}:${pairing.token.slice(0, 8)}`;

	const request = async <T>(
		path: string,
		schema: z.ZodType<T>,
		signal: AbortSignal | undefined,
	): Promise<T> => {
		let response: Response;
		try {
			response = await fetch(`${baseUrl}${path}`, {
				headers: { "x-studio-token": pairing.token },
				signal,
			});
		} catch (error) {
			if (error instanceof DOMException && error.name === "AbortError")
				throw error;
			throw new ConnectorError(
				"unreachable",
				`No connector answered at ${target}.`,
			);
		}

		// The dev proxy answers 599 when the connector refuses the connection; in production fetch throws instead.
		if (import.meta.env.DEV && response.status === 599) {
			throw new ConnectorError(
				"unreachable",
				`No connector answered at ${target}.`,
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
		if (!response.ok) {
			throw new ConnectorError(
				"protocol",
				`Connector returned ${response.status} for ${path}.`,
				response.status,
			);
		}
		const parsed = schema.safeParse(await response.json());
		if (!parsed.success) {
			throw new ConnectorError(
				"protocol",
				`The connector's ${path} response did not match protocol ${PROTOCOL_VERSION}.`,
			);
		}
		return parsed.data;
	};

	return {
		id,
		baseUrl,
		target,
		handshake: (signal) =>
			request("/api/studio/handshake", handshakeSchema, signal),
	};
};
