import type { JobsErrorCode } from "./contract";

export class StudioJobsError extends Error {
	readonly code: JobsErrorCode;

	constructor(code: JobsErrorCode, message: string) {
		super(message);
		this.name = "StudioJobsError";
		this.code = code;
	}
}

/** ioredis and Node socket failures name the host and port (`connect ECONNREFUSED 127.0.0.1:6379`). */
const TRANSPORT_ERROR =
	/\bE(?:CONNREFUSED|CONNRESET|TIMEDOUT|NOTFOUND|HOSTUNREACH|NETUNREACH|AI_AGAIN|PIPE)\b|Connection is closed|Stream isn't writeable|MaxRetriesPerRequest/i;

const TRANSPORT_MESSAGE = "The job store did not answer.";

/**
 * Keeps a lane error as is; anything else becomes `fallback` with the first line of its message, and is logged.
 * Transport failures get fixed text so hosts and ports stay off the wire.
 */
export const toJobsError = (
	cause: unknown,
	fallback: "read_failed" | "write_failed" = "read_failed",
): StudioJobsError => {
	if (cause instanceof StudioJobsError) return cause;
	// Keep the first line only, so Lua script dumps and stacks stay off the wire.
	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	const message = raw.split("\n")[0]?.trim() || "unknown error";
	console.error(`studio jobs lane: ${message}`);
	const code =
		cause instanceof Error && "code" in cause ? String(cause.code) : "";
	const transport = TRANSPORT_ERROR.test(message) || TRANSPORT_ERROR.test(code);
	return new StudioJobsError(fallback, transport ? TRANSPORT_MESSAGE : message);
};
