import { createHash } from "node:crypto";

import type { SecretRedactor } from "./secret-redactor";

const FORBIDDEN_CALLER_HEADERS = new Set([
	"authorization",
	"cookie",
	"x-api-key",
	"x-senly-secret",
	"proxy-authorization",
	"host",
]);

const MUTATING_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAXIMUM_PATH_LENGTH = 2048;
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;

export class PathRejectedError extends Error {
	public override readonly name = "PathRejectedError";
}

/**
 * Accepts a path relative to the Senly base URL and returns it with one
 * leading slash. Rejects anything that could leave the base path or carry a
 * query or fragment: `.` and `..` segments (also percent-encoded), empty
 * segments, backslashes, encoded slashes, `?`, `#`, and control characters.
 */
export const validateRelativePath = (rawPath: string): string => {
	if (rawPath.length === 0 || rawPath.length > MAXIMUM_PATH_LENGTH) {
		throw new PathRejectedError("API path must be 1 to 2048 characters long.");
	}
	if (CONTROL_CHARACTER_PATTERN.test(rawPath)) {
		throw new PathRejectedError(
			"API path must not contain control characters.",
		);
	}
	if (
		rawPath.includes("\\") ||
		rawPath.includes("?") ||
		rawPath.includes("#")
	) {
		throw new PathRejectedError(
			"API path must not contain '\\', '?' or '#'. Pass query parameters through `query`.",
		);
	}
	const withoutLeadingSlash = rawPath.startsWith("/")
		? rawPath.slice(1)
		: rawPath;
	const segments = withoutLeadingSlash.split("/");
	for (const segment of segments) {
		if (segment === "") {
			throw new PathRejectedError("API path must not contain empty segments.");
		}
		let decoded: string;
		try {
			decoded = decodeURIComponent(segment);
		} catch {
			throw new PathRejectedError(
				"API path contains malformed percent-encoding.",
			);
		}
		if (
			decoded === "." ||
			decoded === ".." ||
			decoded.includes("/") ||
			decoded.includes("\\") ||
			CONTROL_CHARACTER_PATTERN.test(decoded)
		) {
			throw new PathRejectedError(
				"API path must stay inside the Senly base path (no '.', '..' or encoded slashes).",
			);
		}
	}
	return `/${segments.join("/")}`;
};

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
	/** The Idempotency-Key sent with a mutating request, or null for a read. */
	readonly idempotencyKey: string | null;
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

/**
 * The default Idempotency-Key repeats for an identical request, so an agent
 * that retries one call cannot move money twice. A caller that means to send
 * the same request again passes its own key.
 */
export const deriveIdempotencyKey = (
	request: CredentialProxyRequest,
): string => {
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
	private readonly basePrefix: string;
	private readonly bearerToken: string | undefined;
	private readonly redactor: SecretRedactor;
	private readonly fetchImplementation: HttpFetchFunction;
	private readonly requestTimeoutMilliseconds: number;

	public constructor(options: CredentialProxyOptions) {
		this.verifiedBaseUrl = new URL(options.baseUrl);
		if (
			this.verifiedBaseUrl.protocol !== "https:" &&
			this.verifiedBaseUrl.protocol !== "http:"
		) {
			throw new Error("Senly base URL must use http or https.");
		}
		this.basePrefix = this.verifiedBaseUrl.pathname.replace(/\/+$/, "");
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

	public getRequestTarget(
		path: string,
		query?: CredentialProxyRequest["query"],
	): string {
		return this.resolveTargetUrl(path, query).href;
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

		let idempotencyKey: string | undefined;
		if (MUTATING_HTTP_METHODS.has(normalizedMethod)) {
			idempotencyKey = request.idempotencyKey ?? deriveIdempotencyKey(request);
			outboundHeaders.set("idempotency-key", idempotencyKey);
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
				redirect: "manual",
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
				idempotencyKey: idempotencyKey ?? null,
			};
		} catch (error) {
			const message =
				error instanceof Error && error.name === "AbortError"
					? `Senly API request timed out after ${this.requestTimeoutMilliseconds} ms.`
					: `Senly API request failed: ${error instanceof Error ? error.message : String(error)}`;
			throw new Error(this.redactor.redactText(message));
		} finally {
			clearTimeout(timeoutHandle);
		}
	}

	private resolveTargetUrl(
		relativePath: string,
		query?: Readonly<Record<string, string | number | boolean>>,
	): URL {
		const sanitizedPath = validateRelativePath(relativePath);
		const expectedPathname = `${this.basePrefix}${sanitizedPath}`;
		const resolvedUrl = new URL(expectedPathname, this.verifiedBaseUrl.origin);
		if (
			resolvedUrl.origin !== this.verifiedBaseUrl.origin ||
			!resolvedUrl.pathname.startsWith(`${this.basePrefix}/`)
		) {
			throw new PathRejectedError(
				"Outbound request path escaped the verified Senly base path.",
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
