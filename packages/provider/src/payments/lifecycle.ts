import * as z from "zod";

import type { QueryResult } from "../contract";

type Review = Extract<QueryResult, { status: "review" }>;
type PaymentDecision =
	| Review
	| { status: "pending" }
	| { status: "verify"; outcome: "failed" | "succeeded" };

const unknownStatus = z.enum([
	"pending",
	"incomplete_evidence",
	"conflicting_evidence",
]);
type StatusCodes = string | readonly string[];
interface LifecycleDefinition {
	readonly pending?: StatusCodes;
	readonly failed: StatusCodes;
	readonly succeeded: StatusCodes;
	readonly unknown: z.input<typeof unknownStatus>;
}

const statusCode = z.string().refine((code) => code.trim().length > 0);
const statusCodes = z.union([
	statusCode.transform((code) => [code]),
	z.array(statusCode).readonly(),
]);
const lifecycleSchema = z.strictObject({
	pending: statusCodes.optional(),
	failed: statusCodes,
	succeeded: statusCodes,
	unknown: unknownStatus,
});
export function conflictingEvidence(): Review {
	return { status: "review", reason: "conflicting_evidence" };
}

export function incompleteEvidence(): Review {
	return { status: "review", reason: "incomplete_evidence" };
}

/** Maps provider codes to a pending payment, a review reason or an outcome requiring evidence. */
export function definePaymentLifecycle(definition: LifecycleDefinition) {
	const parsed = lifecycleSchema.safeParse(definition);
	if (!parsed.success) {
		const field = parsed.error.issues[0]?.path[0];
		throw new TypeError(
			"Invalid payment lifecycle " +
				(field ? String(field) : "definition") +
				". Use nonempty status codes and choose pending, incomplete_evidence or conflicting_evidence for unknown codes.",
		);
	}
	const statuses = parsed.data;
	const outcomes = new Map<string, "pending" | "failed" | "succeeded">();
	for (const outcome of ["pending", "failed", "succeeded"] as const) {
		for (const code of statuses[outcome] ?? []) {
			if (outcomes.has(code))
				throw new TypeError("Duplicate payment status code: " + code);
			outcomes.set(code, outcome);
		}
	}
	const { unknown } = statuses;
	return (code: string): PaymentDecision => {
		const outcome = outcomes.get(code);
		switch (outcome) {
			case "pending":
				return { status: "pending" };
			case undefined:
				if (unknown === "pending") return { status: "pending" };
				return { status: "review", reason: unknown };
			case "failed":
			case "succeeded":
				return { status: "verify", outcome };
		}
	};
}
