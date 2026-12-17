import { type CursorParam, InvalidCursorError } from "@senly/errors";
import { APIError } from "better-call";
import * as z from "zod";

export type InputLocation = "body" | "query" | "path";

export type ValidationErrorItem = {
	param: string;
	location: InputLocation;
	message: string;
};

type IssuePath = readonly (PropertyKey | { key: PropertyKey })[] | undefined;

const issueDetailSchema = z
	.object({
		code: z.string().optional(),
		expected: z.string().optional(),
		origin: z.string().optional(),
		format: z.string().optional(),
		values: z.array(z.unknown()).optional(),
		keys: z.array(z.string()).optional(),
		minimum: z.union([z.number(), z.bigint()]).optional(),
		maximum: z.union([z.number(), z.bigint()]).optional(),
		inclusive: z.boolean().optional(),
		errors: z.array(z.array(z.unknown())).optional(),
	})
	.catch({});

const joinChoices = (choices: readonly string[]) =>
	choices.length < 2
		? (choices[0] ?? "")
		: `${choices.slice(0, -1).join(", ")} or ${choices.at(-1)}`;

/** The values or types a union accepts, read from the first issue of each branch. */
const unionChoices = (branches: readonly (readonly unknown[])[]): string[] => {
	const choices = new Set<string>();
	for (const [first] of branches) {
		const branch = issueDetailSchema.parse(first);
		if (branch.code === "invalid_value") {
			for (const value of branch.values ?? []) choices.add(String(value));
		} else if (branch.expected === "boolean") {
			choices.add("true");
			choices.add("false");
		} else if (branch.code === "invalid_type" && branch.expected) {
			choices.add(TYPE_NAMES.get(branch.expected) ?? `a ${branch.expected}`);
		}
	}
	return [...choices];
};

const ZOD_DEFAULT_MESSAGE =
	/^(Invalid input|Invalid option|Too small:|Too big:|Unrecognized keys?:|Invalid (string|number|key|element)\b|Invalid [\w ]+$)/;

const MISSING_VALUE = /^Invalid input: expected \w+, received undefined$/;

const TYPE_NAMES = new Map<string, string>([
	["int", "an integer"],
	["number", "a number"],
	["string", "a string"],
	["boolean", "true or false"],
	["object", "an object"],
	["array", "an array"],
	["date", "a date"],
	["bigint", "an integer"],
]);

const FORMAT_NAMES = new Map<string, string>([
	["email", "email address"],
	["url", "URL"],
	["uuid", "UUID"],
	["datetime", "ISO 8601 date and time"],
	["date", "ISO 8601 date"],
]);

const formatParam = (location: InputLocation, path: IssuePath): string => {
	const segments = (path ?? []).map((segment) =>
		segment instanceof Object ? segment.key : segment,
	);
	if (segments.length === 0) return location;
	return segments
		.map((segment, index) => {
			if (Object.prototype.toString.call(segment) === "[object Number]") {
				return `[${String(segment)}]`;
			}
			return index === 0 ? String(segment) : `.${String(segment)}`;
		})
		.join("");
};

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

const describeBound = (
	param: string,
	origin: string | undefined,
	limit: number | bigint,
	direction: "at least" | "at most",
) => {
	if (origin === "string") {
		if (direction === "at least" && limit === 1)
			return `${param} must not be empty.`;
		return `${param} must be ${direction} ${limit} characters.`;
	}
	if (origin === "array" || origin === "set") {
		return `${param} must have ${direction} ${limit} ${limit === 1 ? "item" : "items"}.`;
	}
	return `${param} must be ${direction} ${limit}.`;
};

type IssueDetail = z.infer<typeof issueDetailSchema>;

const describeIssue = (
	param: string,
	message: string,
	detail: IssueDetail,
	missing: boolean,
): string => {
	const expected =
		detail.expected ?? message.match(/^Invalid input: expected (\w+),/)?.[1];

	if (missing || MISSING_VALUE.test(message)) return `${param} is required.`;
	if (!ZOD_DEFAULT_MESSAGE.test(message))
		return `${param}: ${sentence(message)}`;

	switch (detail.code ?? (expected ? "invalid_type" : undefined)) {
		case "invalid_type":
			return `${param} must be ${TYPE_NAMES.get(expected ?? "") ?? `a ${expected}`}.`;
		case "invalid_value":
			return `${param} must be ${joinChoices((detail.values ?? []).map(String))}.`;
		case "too_small":
			if (detail.minimum === undefined) break;
			return describeBound(param, detail.origin, detail.minimum, "at least");
		case "too_big":
			if (detail.maximum === undefined) break;
			return describeBound(param, detail.origin, detail.maximum, "at most");
		case "invalid_format":
			return `${param} must be a valid ${FORMAT_NAMES.get(detail.format ?? "") ?? detail.format ?? "value"}.`;
		case "unrecognized_keys":
			return `${param} has unknown ${detail.keys?.length === 1 ? "field" : "fields"}: ${(detail.keys ?? []).join(", ")}.`;
		case "invalid_union": {
			const choices = unionChoices(detail.errors ?? []);
			if (choices.length > 0)
				return `${param} must be ${joinChoices(choices)}.`;
			break;
		}
	}
	return `${param} is not valid.`;
};

type SchemaIssue = { message: string; path?: IssuePath; input?: unknown };

/** Turns schema issues into one plain sentence per problem, in schema order; `inputReported` marks issues parsed with zod's `reportInput`. */
export const toValidationErrors = (
	location: InputLocation,
	issues: readonly SchemaIssue[],
	inputReported = false,
): ValidationErrorItem[] =>
	issues.map((issue) => {
		const detail = issueDetailSchema.parse(issue);
		const path =
			detail.code === "unrecognized_keys" && detail.keys?.length === 1
				? [...(issue.path ?? []), ...detail.keys]
				: issue.path;
		const param = formatParam(location, path);
		const missing =
			inputReported &&
			issue.input === undefined &&
			detail.code !== "unrecognized_keys";
		return {
			param,
			location,
			message: describeIssue(param, issue.message, detail, missing),
		};
	});

const isCursorParam = (param: string): param is CursorParam =>
	param === "starting_after" || param === "ending_before";

/** The 400 the router answers when a request fails its schema. */
export const validationFailure = (
	location: InputLocation,
	issues: readonly SchemaIssue[],
	inputReported = false,
): APIError | InvalidCursorError => {
	const errors = toValidationErrors(location, issues, inputReported);
	const [first] = errors;
	if (
		location === "query" &&
		first &&
		isCursorParam(first.param) &&
		errors.every((error) => isCursorParam(error.param))
	) {
		return new InvalidCursorError(first.param);
	}
	return new APIError(400, {
		code: "VALIDATION_ERROR",
		message: first?.message ?? `The request ${location} is not valid.`,
		errors,
	});
};

/** Reshapes better-call's own schema failures into the same VALIDATION_ERROR body. */
export const rejectRouterValidation = ({
	message,
	issues,
}: {
	message: string;
	issues: readonly { message: string; path?: IssuePath }[];
}): never => {
	const location = message.startsWith("[query") ? "query" : "body";
	throw validationFailure(location, issues);
};

export const validationErrorsSchema = z.array(
	z.object({
		param: z.string(),
		location: z.enum(["body", "query", "path"]),
		message: z.string(),
	}),
);

const LEGACY_SEGMENT =
	/\[(body|query|path)(?:\.([^\]]+))?\]\s([^]*?)(?=; \[(?:body|query|path)[.\]]|$)/g;

/** Reads the problem list from a VALIDATION_ERROR, or rebuilds it from better-call's `[body.field] message` text. */
export const readValidationErrors = (
	body: { errors?: unknown; message?: unknown } | undefined,
	fallbackMessage: string,
): ValidationErrorItem[] => {
	const parsed = validationErrorsSchema.safeParse(body?.errors);
	if (parsed.success && parsed.data.length > 0) return parsed.data;

	const parsedMessage = z.string().safeParse(body?.message);
	const text = parsedMessage.success ? parsedMessage.data : fallbackMessage;
	const legacy = [...text.matchAll(LEGACY_SEGMENT)].map(
		([, location = "body", path, message = ""]) => {
			const inputLocation = z
				.enum(["body", "query", "path"])
				.catch("body")
				.parse(location);
			return toValidationErrors(inputLocation, [
				{
					message,
					path: path
						?.split(".")
						.map((part) => (/^\d+$/.test(part) ? Number(part) : part)),
				},
			])[0];
		},
	);
	const items = legacy.filter((item) => item !== undefined);
	return items.length > 0
		? items
		: [{ param: "body", location: "body", message: sentence(text) }];
};
