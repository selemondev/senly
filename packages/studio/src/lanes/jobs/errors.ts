import type { JobsErrorCode } from "./contract";

export class StudioJobsError extends Error {
	readonly code: JobsErrorCode;

	constructor(code: JobsErrorCode, message: string) {
		super(message);
		this.name = "StudioJobsError";
		this.code = code;
	}
}

const TRANSPORT_ERROR =
	/\bE(?:CONNREFUSED|CONNRESET|TIMEDOUT|NOTFOUND|HOSTUNREACH|NETUNREACH|AI_AGAIN|PIPE)\b|Connection is closed|Stream isn't writeable|MaxRetriesPerRequest/i;

const TRANSPORT_MESSAGE = "The job store did not answer.";

export const toJobsError = (
	cause: unknown,
	fallback: "read_failed" | "write_failed" = "read_failed",
): StudioJobsError => {
	if (cause instanceof StudioJobsError) return cause;
	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	const message = raw.split("\n")[0]?.trim() || "unknown error";
	console.error(`studio jobs lane: ${message}`);
	const code =
		cause instanceof Error && "code" in cause ? String(cause.code) : "";
	const transport = TRANSPORT_ERROR.test(message) || TRANSPORT_ERROR.test(code);
	return new StudioJobsError(fallback, transport ? TRANSPORT_MESSAGE : message);
};
