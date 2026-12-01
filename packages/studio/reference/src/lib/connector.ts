import * as z from "zod";

import type { Pairing } from "./pairing.ts";

const VERSIONS_PATH = "/api/studio/reference/versions";
const SCHEMA_PATH = "/api/studio/reference/schema";
const PLAYGROUND_PATH = "/api/studio/reference/playground";

const playgroundSchema = z.object({
	authorization: z.string().nullable(),
	expiresAt: z.number().nullable().default(null),
});

export type PlaygroundAccess = z.infer<typeof playgroundSchema>;

export const apiVersionListSchema = z.object({
	versions: z.array(z.string().min(1)).min(1),
	current: z.string().min(1),
});

export type ApiVersionList = z.infer<typeof apiVersionListSchema>;

export const openApiDocumentSchema = z.looseObject({
	openapi: z.string().min(1),
	info: z.looseObject({
		title: z.string().min(1),
		version: z.string().min(1),
		description: z.string().optional(),
	}),
	servers: z.array(z.looseObject({ url: z.string() })).optional(),
	tags: z
		.array(
			z.looseObject({
				name: z.string().min(1),
				description: z.string().optional(),
			}),
		)
		.optional(),
	paths: z.record(z.string(), z.record(z.string(), z.unknown())),
	webhooks: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

export type OpenApiDocument = z.infer<typeof openApiDocumentSchema>;

export type ConnectorFailure =
	| { kind: "unreachable"; detail: string }
	| { kind: "unauthorized" }
	| { kind: "invalid-version"; version: string }
	| { kind: "http"; status: number; detail: string }
	| { kind: "malformed"; detail: string };

export class ConnectorError extends Error {
	readonly failure: ConnectorFailure;

	constructor(failure: ConnectorFailure, message: string) {
		super(message);
		this.name = "ConnectorError";
		this.failure = failure;
	}
}

const request = async (
	pairing: Pairing,
	path: string,
	search?: URLSearchParams,
): Promise<unknown> => {
	const query = search === undefined ? "" : `?${search.toString()}`;
	const base = import.meta.env.DEV ? "" : `http://127.0.0.1:${pairing.port}`;
	const url = `${base}${path}${query}`;

	let response: Response;
	try {
		response = await fetch(url, {
			headers: { "x-studio-token": pairing.token, accept: "application/json" },
		});
	} catch (cause) {
		throw new ConnectorError(
			{
				kind: "unreachable",
				detail: cause instanceof Error ? cause.message : String(cause),
			},
			`Could not reach the Senly Studio connector at ${url}`,
		);
	}

	if (response.status === 599) {
		throw new ConnectorError(
			{ kind: "unreachable", detail: "Connection refused." },
			`Could not reach the Senly Studio connector at ${url}`,
		);
	}

	if (response.status === 401 || response.status === 403) {
		throw new ConnectorError(
			{ kind: "unauthorized" },
			"The studio token was rejected",
		);
	}

	const body = await response.text();
	let decoded: unknown = null;
	let decodable = true;
	try {
		decoded = JSON.parse(body);
	} catch {
		decodable = false;
	}

	if (!response.ok) {
		const code = errorCodeOf(decoded);
		if (response.status === 400 && code === "invalid_version") {
			throw new ConnectorError(
				{ kind: "invalid-version", version: search?.get("version") ?? "" },
				"The connector does not document that api version",
			);
		}
		throw new ConnectorError(
			{
				kind: "http",
				status: response.status,
				detail: code ?? body.slice(0, 200),
			},
			`The connector answered ${response.status}`,
		);
	}

	if (!decodable) {
		throw new ConnectorError(
			{ kind: "malformed", detail: "response body was not JSON" },
			"The connector's response was not JSON",
		);
	}

	return decoded;
};

const errorEnvelopeSchema = z.object({
	code: z.string().min(1).optional(),
	error: z
		.union([
			z.string().min(1),
			z.object({ code: z.string().min(1).optional() }),
		])
		.optional(),
});

const errorCodeOf = (decoded: unknown): string | undefined => {
	const parsed = errorEnvelopeSchema.safeParse(decoded);
	if (!parsed.success) return undefined;
	const { code, error } = parsed.data;
	if (code !== undefined) return code;
	if (typeof error === "string") return error;
	return error?.code;
};

export const fetchVersions = async (
	pairing: Pairing,
): Promise<ApiVersionList> => {
	const parsed = apiVersionListSchema.safeParse(
		await request(pairing, VERSIONS_PATH),
	);
	if (!parsed.success) {
		throw new ConnectorError(
			{ kind: "malformed", detail: z.prettifyError(parsed.error) },
			"The connector's version list did not match the expected shape",
		);
	}
	const list = parsed.data;
	return list.versions.includes(list.current)
		? list
		: { versions: [list.current, ...list.versions], current: list.current };
};

export const fetchDocument = async (
	pairing: Pairing,
	version: string,
): Promise<OpenApiDocument> => {
	const parsed = openApiDocumentSchema.safeParse(
		await request(pairing, SCHEMA_PATH, new URLSearchParams({ version })),
	);
	if (!parsed.success) {
		throw new ConnectorError(
			{ kind: "malformed", detail: z.prettifyError(parsed.error) },
			"The connector's OpenAPI document did not match the expected shape",
		);
	}
	return parsed.data;
};

export const fetchPlaygroundAuthorization = async (
	pairing: Pairing,
): Promise<PlaygroundAccess> => {
	const parsed = playgroundSchema.safeParse(
		await request(pairing, PLAYGROUND_PATH),
	);
	if (!parsed.success) {
		throw new ConnectorError(
			{ kind: "malformed", detail: z.prettifyError(parsed.error) },
			"The connector's playground settings did not match the expected shape",
		);
	}
	return parsed.data;
};
