import type { SecretRedactor } from "../security/secret-redactor";

export type ToolTextResult = {
	readonly isError: boolean;
	readonly content: Array<{ type: "text"; text: string }>;
};

export type JsonToolResultFormatter = <T>(
	payload: T,
	isError?: boolean,
) => ToolTextResult;

/** Formats a tool result as redacted, pretty JSON text. */
export const createJsonToolResultFormatter =
	(redactor: SecretRedactor): JsonToolResultFormatter =>
	(payload, isError = false) => ({
		isError,
		content: [
			{
				type: "text",
				text: JSON.stringify(redactor.redactValue(payload), null, 2),
			},
		],
	});

/** A plain-text error result, redacted. */
export const createTextErrorResult =
	(redactor: SecretRedactor) =>
	(message: string): ToolTextResult => ({
		isError: true,
		content: [{ type: "text", text: redactor.redactText(message) }],
	});
