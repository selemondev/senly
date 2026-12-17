import { ApiError } from "@senly/errors";
import type * as z from "zod";

export type SendStateSubject = "refund" | "payout";

export class SendStateUnreadableError extends ApiError {
	readonly subject: SendStateSubject;
	readonly fields: string[];

	constructor(subject: SendStateSubject, fields: string[]) {
		super(
			`The send state in provider_metadata is unreadable (${fields.join(", ")}). Senly sent nothing.`,
			"SEND_STATE_UNREADABLE",
			409,
			{ subject, fields },
		);
		this.name = "SendStateUnreadableError";
		this.subject = subject;
		this.fields = fields;
	}
}

export const isSendStateUnreadable = (
	error: unknown,
): error is SendStateUnreadableError =>
	error instanceof SendStateUnreadableError;

// STRUCTURAL: parses unvalidated provider_metadata through the caller's Zod schema at the send-state boundary.
export const readSendState = <TSchema extends z.ZodType>(
	subject: SendStateSubject,
	schema: TSchema,
	metadata: unknown,
): z.output<TSchema> => {
	const parsed = schema.safeParse(metadata ?? {});
	if (parsed.success) return parsed.data;
	throw new SendStateUnreadableError(subject, [
		...new Set(
			parsed.error.issues.map((issue) =>
				issue.path.length === 0 ? "provider_metadata" : String(issue.path[0]),
			),
		),
	]);
};

export const whenSendStateUnreadable = <T, TFallback>(
	fallback: TFallback,
	read: () => T,
): T | TFallback => {
	try {
		return read();
	} catch (error) {
		if (isSendStateUnreadable(error)) return fallback;
		throw error;
	}
};
