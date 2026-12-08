import { createHash } from "node:crypto";

import type { SecretRedactor } from "./secret-redactor";

const FORBIDDEN_CALLER_HEADERS = new Set([
	"authorization",
	"cookie",
	"x-api-key",
	"x-senly-secret",
	"proxy-authorization",
]);

const MUTATING_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface CredentialProxyRequest {
	readonly method: string;
	readonly path: string;
	readonly query?: Readonly<Record<string, string | number | boolean>>;
	readonly body?: unknown;
	readonly headers?: Readonly<Record<string, string>>;
	readonly idempotencyKey?: string;
}

export interface CredentialProxyResponse {
	readonly status: number;
	readonly ok: boolean;
	readonly url: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: unknown;
}

export type HttpFetchFunction = (
	input: RequestInfo | URL,
	init?: RequestInit,
) => Promise<Response>;

export interface CredentialProxyOptions {
	readonly baseUrl: string;
	readonly bearerToken?: string;
	readonly redactor: SecretRedactor;
	readonly fetchImplementation?: HttpFetchFunction;
	readonly requestTimeoutMilliseconds?: number;
}

const deriveIdempotencyKey = (request: CredentialProxyRequest): string => {
	const digest = createHash("sha256")
		.update(
			JSON.stringify({
				method: request.method.toUpperCase(),
				path: request.path,
				query: request.query ?? null,
				body: request.body ?? null,
			}),
		)
		.digest("hex")
		.slice(0, 32);
	return `mcp_${digest}`;
};

export class CredentialProxy {
	private readonly verifiedBaseUrl: URL;
	private readonly bearerToken: string | undefined;
	private readonly redactor: SecretRedactor;
	private readonly fetchImplementation: HttpFetchFunction;
	private readonly requestTimeoutMilliseconds: number;

	public constructor(options: CredentialProxyOptions) {
		this.verifiedBaseUrl = new URL(options.baseUrl);
		this.bearerToken = options.bearerToken?.trim() || undefined;
		this.redactor = options.redactor;
		this.fetchImplementation = options.fetchImplementation ?? fetch;
		this.requestTimeoutMilliseconds =
			options.requestTimeoutMilliseconds ?? 15_000;

		if (this.bearerToken !== undefined) {
			this.redactor.registerSensitiveValue(this.bearerToken);
		}
	}

	public getOriginSummary(): string {
		return this.verifiedBaseUrl.origin;
	}

	public async execute(
		request: CredentialProxyRequest,
	): Promise<CredentialProxyResponse> {
		const normalizedMethod = request.method.toUpperCase();
		const targetUrl = this.resolveTargetUrl(request.path, request.query);

		const outboundHeaders = new Headers();
		outboundHeaders.set("accept", "application/json");

		if (request.headers !== undefined) {
			for (const [headerName, headerValue] of Object.entries(request.headers)) {
				const loweredHeaderName = headerName.toLowerCase();
				if (FORBIDDEN_CALLER_HEADERS.has(loweredHeaderName)) {
					throw new Error(
						`Caller-supplied credential header '${headerName}' is rejected. Credentials are injected exclusively by the MCP CredentialProxy.`,
					);
				}
				outboundHeaders.set(headerName, headerValue);
			}
		}

		if (this.bearerToken !== undefined) {
			outboundHeaders.set("authorization", `Bearer ${this.bearerToken}`);
		}

		let serializedBody: string | undefined;
		if (request.body !== undefined && normalizedMethod !== "GET") {
			outboundHeaders.set("content-type", "application/json");
			serializedBody = JSON.stringify(request.body);
		}

		if (MUTATING_HTTP_METHODS.has(normalizedMethod)) {
			outboundHeaders.set(
				"idempotency-key",
				request.idempotencyKey ?? deriveIdempotencyKey(request),
			);
		}

		const abortController = new AbortController();
		const timeoutHandle = setTimeout(() => {
			abortController.abort();
		}, this.requestTimeoutMilliseconds);

		try {
			const response = await this.fetchImplementation(targetUrl.toString(), {
				method: normalizedMethod,
				headers: outboundHeaders,
				body: serializedBody,
				signal: abortController.signal,
			});

			const responseHeaders: Record<string, string> = {};
			response.headers.forEach((headerValue, headerName) => {
				if (!this.redactor.isSensitiveFieldName(headerName)) {
					responseHeaders[headerName] = this.redactor.redactText(headerValue);
				}
			});

			const rawResponseText = await response.text();
			let parsedBody: unknown;
			try {
				parsedBody =
					rawResponseText === "" ? null : JSON.parse(rawResponseText);
			} catch {
				parsedBody = rawResponseText;
			}

			return {
				status: response.status,
				ok: response.ok,
				url: this.redactor.redactText(targetUrl.toString()),
				headers: responseHeaders,
				body: this.redactor.redactValue(parsedBody),
			};
		} finally {
			clearTimeout(timeoutHandle);
		}
	}

	private resolveTargetUrl(
		relativePath: string,
		query?: Readonly<Record<string, string | number | boolean>>,
	): URL {
		const sanitizedPath = relativePath.startsWith("/")
			? relativePath
			: `/${relativePath}`;
		const basePrefix = this.verifiedBaseUrl.pathname.replace(/\/$/, "");
		const resolvedUrl = new URL(
			`${basePrefix}${sanitizedPath}`,
			this.verifiedBaseUrl.origin,
		);
		if (resolvedUrl.origin !== this.verifiedBaseUrl.origin) {
			throw new Error(
				"Outbound request path escaped the verified Senly origin.",
			);
		}
		if (query !== undefined) {
			for (const [paramKey, paramValue] of Object.entries(query)) {
				resolvedUrl.searchParams.set(paramKey, String(paramValue));
			}
		}
		return resolvedUrl;
	}
}
