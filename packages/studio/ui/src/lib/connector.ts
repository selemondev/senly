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
	testClocks: z.boolean().optional(),
	billingTimeZone: z.string().optional(),
});

export type Handshake = z.infer<typeof handshakeSchema>;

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

export const connectorBaseUrl = (port: number): string =>
	import.meta.env.DEV ? "/connector" : connectorTarget(port);

export const connectorTarget = (port: number): string => {
	const servedOverHttp =
		typeof location !== "undefined" && location.protocol === "http:";
	return `http://${servedOverHttp ? location.hostname : "127.0.0.1"}:${port}`;
};

export const readConnectorBody = async <T>(
	response: Response,
	schema: z.ZodType<T>,
	path: string,
	target: string,
): Promise<T> => {
	let body: unknown;
	try {
		body = await response.json();
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError")
			throw error;
		throw new ConnectorError(
			"unreachable",
			`The response to ${path} from ${target} was not valid JSON.`,
		);
	}
	const parsed = schema.safeParse(body);
	if (!parsed.success) {
		throw new ConnectorError(
			"protocol",
			`The connector's ${path} response did not match protocol ${PROTOCOL_VERSION}.`,
		);
	}
	return parsed.data;
};

export type ConnectorClient = {
	id: string;
	baseUrl: string;
	target: string;
	handshake(signal?: AbortSignal): Promise<Handshake>;
};

export const createConnectorClient = (pairing: Pairing): ConnectorClient => {
	const baseUrl = pairing.port === null ? "" : connectorBaseUrl(pairing.port);
	const target =
		pairing.port === null
			? window.location.origin
			: connectorTarget(pairing.port);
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
				"unreachable",
				`${target} answered ${response.status} for ${path}, so it is not a Senly connector.`,
				response.status,
			);
		}
		return readConnectorBody(response, schema, path, target);
	};

	return {
		id,
		baseUrl,
		target,
		handshake: (signal) =>
			request("/api/studio/handshake", handshakeSchema, signal),
	};
};
