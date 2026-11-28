import { runInSavepoint } from "@/core/context";
import type { AdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { LedgerFindingResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DbLedgerFinding } from "@/core/types/db/schema/db";

import { createCursorPager } from "./pagination";

type LedgerFindingMethodKeys = "recordLedgerFindings" | "listLedgerFindings";

export interface LedgerFindingMethodDeps {
	ops: Pick<
		AdapterOperations,
		"create" | "findAll" | "findMany" | "findOne" | "update"
	>;
}

const unix = (date: Date) => Math.floor(date.getTime() / 1000);

export const ledgerFindingResponse = (
	row: DbLedgerFinding,
): LedgerFindingResponse => ({
	id: addPrefix("ledger_findings", row.id),
	object: "ledger_finding",
	invariant: row.invariant,
	// SAFETY: severity is written only from recordLedgerFindings input.
	severity: row.severity as LedgerFindingResponse["severity"],
	detail: row.detail,
	// SAFETY: evidence is written only from recordLedgerFindings input, always a JSON object.
	evidence: row.evidence as Record<string, unknown>,
	detected_at: unix(row.detected_at),
	last_seen_at: unix(row.last_seen_at),
});

export const createLedgerFindingMethods = (
	deps: LedgerFindingMethodDeps,
): Pick<InternalAdapter, LedgerFindingMethodKeys> => {
	const { create, findAll, update } = deps.ops;
	const cursorPage = createCursorPager(deps.ops);

	return {
		recordLedgerFindings: async (findings, { at, unchecked }) => {
			const current = new Map(findings.map((f) => [f.finding_key, f]));
			const open = new Map(
				(
					await findAll(
						"ledger_findings",
						[{ field: "resolved_at", value: null }],
						{ lock: "update" },
					)
				).map((row) => [row.finding_key, row]),
			);
			const detected: LedgerFindingResponse[] = [];

			for (const finding of current.values()) {
				const fields = {
					severity: finding.severity,
					detail: finding.detail,
					evidence: finding.evidence,
					last_seen_at: at,
				};
				const known =
					open.get(finding.finding_key) ??
					(
						await findAll(
							"ledger_findings",
							[{ field: "finding_key", value: finding.finding_key }],
							{ lock: "update" },
						)
					)[0];
				if (known && known.resolved_at === null) {
					await update(
						"ledger_findings",
						[{ field: "id", value: known.id }],
						fields,
					);
					continue;
				}
				if (known) {
					const row = await update(
						"ledger_findings",
						[{ field: "id", value: known.id }],
						{ ...fields, detected_at: at, resolved_at: null },
					);
					if (row) detected.push(ledgerFindingResponse(row));
					continue;
				}
				try {
					const row = await runInSavepoint(() =>
						create("ledger_findings", {
							finding_key: finding.finding_key,
							invariant: finding.invariant,
							...fields,
							detected_at: at,
							resolved_at: null,
						}),
					);
					detected.push(ledgerFindingResponse(row));
				} catch (error) {
					if (!isUniqueConstraintViolation(error)) throw error;
					const [raced] = await findAll(
						"ledger_findings",
						[{ field: "finding_key", value: finding.finding_key }],
						{ lock: "update" },
					);
					if (!raced) throw error;
					await update(
						"ledger_findings",
						[{ field: "id", value: raced.id }],
						fields,
					);
				}
			}

			let resolved = 0;
			for (const row of open.values()) {
				if (current.has(row.finding_key) || unchecked.includes(row.invariant)) {
					continue;
				}
				await update("ledger_findings", [{ field: "id", value: row.id }], {
					resolved_at: at,
				});
				resolved += 1;
			}
			return { detected, resolved };
		},

		listLedgerFindings: async (limit, startingAfter, endingBefore) => {
			const { rows, hasMore } = await cursorPage(
				"ledger_findings",
				[{ field: "resolved_at", value: null }],
				{
					limit,
					startingAfter: startingAfter && stripPrefix(startingAfter),
					endingBefore: endingBefore && stripPrefix(endingBefore),
				},
			);
			return {
				object: "list",
				data: rows.map(ledgerFindingResponse),
				has_more: hasMore,
			};
		},
	};
};
