import { ApiError } from "@senly/errors";
import { APIError as BaseAPIError } from "better-call";

/**
 * Refactor notes:
 * - Reduced the API-error type guard to the minimal equivalent form.
 */
type APIErrorWithHeaders = {
	statusCode: number;
	headers?: HeadersInit;
};

export const isAPIErrorWithHeaders = (e: unknown): e is APIErrorWithHeaders => {
	if (!e || typeof e !== "object") return false;

	const candidate = e as { name?: unknown; statusCode?: unknown };
	return (
		(e instanceof BaseAPIError ||
			e instanceof ApiError ||
			candidate.name === "APIError") &&
		typeof candidate.statusCode === "number"
	);
};
