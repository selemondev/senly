import * as z from "zod";

import type { Pairing } from "./pairing";

/** The only connector protocol this UI build speaks. */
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

/**
 * Why the UI distinguishes these: each maps to a different recovery screen.
 * `unreachable` means no connector is listening (or the browser refused the
 * local-network request); `unauthorized` means the token is stale — the
 * connector rotates it every run; `forbidden` means this origin is not on the
 * connector's allowlist; `protocol` means we talked to something that is not
 * a connector of a version we understand.
 */
// A schema rather than a bare union because the console's run trail persists
// the kind of a failed run and parses it back out of `localStorage`.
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

// In dev the requests go through Vite's same-origin proxy (see vite.config.ts)
// so the browser never treats them as local-network requests. `target` names
// the connector itself either way — that is what a developer needs to see.
export const connectorBaseUrl = (port: number): string =>
	import.meta.env.DEV ? "/connector" : connectorTarget(port);

export const connectorTarget = (port: number): string =>
	`http://127.0.0.1:${port}`;

export type ConnectorClient = {
	/**
	 * Identifies this pairing for cache keys. A token prefix is enough to tell
	 * two pairings apart (they are 32 random bytes) without spreading the
	 * whole credential through query keys and devtools output.
	 */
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

	// Every response is parsed here, so no caller ever handles a raw payload.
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

		// The dev proxy answers 599 when the connector refused the connection;
		// in production the fetch above throws instead.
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
