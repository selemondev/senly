import type { SchemaIssue } from "../ir.js";

export class SchemaError extends Error {
	readonly issues: SchemaIssue[];

	constructor(issues: SchemaIssue[]) {
		const cause = issues.find((issue) => issue.cause !== undefined)?.cause;
		super(
			issues.map((issue) => `${issue.code}: ${issue.message}`).join("\n"),
			cause === undefined ? undefined : { cause },
		);
		this.name = "SchemaError";
		this.issues = issues;
	}
}

export const throwOnErrors = (issues: SchemaIssue[]): void => {
	const errors = issues.filter((issue) => issue.level === "error");
	if (errors.length > 0) throw new SchemaError(errors);
};
