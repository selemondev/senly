import * as z from "zod";

import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	operatorApprovalReasonSchema,
	operatorApprovalRequestSchema,
	operatorApprovalResultSchema,
} from "@/core/schemas";
import type {
	InternalAdapter,
	OperatorApprovalRecord,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbOperatorApproval } from "@/core/types/db/schema/db";

type OperatorApprovalsMethodKeys =
	| "createOperatorApproval"
	| "findOperatorApprovalById"
	| "lockOperatorApproval"
	| "listOperatorApprovals"
	| "updateOperatorApproval";

const storedReasonsSchema = z.array(operatorApprovalReasonSchema);
const storedResultSchema = operatorApprovalResultSchema.nullable();

export const operatorApprovalRecord = (
	row: DbOperatorApproval,
): OperatorApprovalRecord => ({
	...operatorApprovalRequestSchema.parse({
		action: row.action,
		payload: row.payload,
	}),
	id: addPrefix("operator_approvals", row.id),
	object_type: row.object_type,
	object_id: row.object_id,
	reasons: storedReasonsSchema.parse(row.reasons),
	amount: row.amount,
	currency: row.currency,
	status: row.status,
	approval_kind: row.approval_kind,
	requested_by: row.requested_by,
	requested_at: row.requested_at,
	self_approve_after: row.self_approve_after,
	decided_by: row.decided_by,
	decided_at: row.decided_at,
	result: storedResultSchema.parse(row.result ?? null),
	created_at: row.created_at,
	updated_at: row.updated_at,
});

export const createOperatorApprovalsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, OperatorApprovalsMethodKeys> => {
	const { create, cursorPage, findMany, findOne, update } = ctx;

	return {
		createOperatorApproval: async (input) => {
			const row = await create("operator_approvals", {
				action: input.action,
				payload: input.payload,
				object_type: input.object_type,
				object_id: input.object_id,
				reasons: [...input.reasons],
				amount: input.amount,
				currency: input.currency,
				status: "pending",
				requested_by: input.requested_by,
				requested_at: input.requested_at,
				self_approve_after: input.self_approve_after,
			});
			return operatorApprovalRecord(row);
		},

		findOperatorApprovalById: async (approvalId) => {
			const row = await findOne("operator_approvals", [
				{ field: "id", value: stripPrefix(approvalId) },
			]);
			return row ? operatorApprovalRecord(row) : null;
		},

		lockOperatorApproval: async (approvalId) => {
			const [row] = await findMany(
				"operator_approvals",
				[{ field: "id", value: stripPrefix(approvalId) }],
				{ limit: 1, lock: "update" },
			);
			return row ? operatorApprovalRecord(row) : null;
		},

		listOperatorApprovals: async (
			limit,
			startingAfter,
			endingBefore,
			where,
		) => {
			const filters: Where[] = [];
			if (where?.status) {
				filters.push({ field: "status", value: where.status });
			}
			if (where?.object_type) {
				filters.push({ field: "object_type", value: where.object_type });
			}
			if (where?.object_id) {
				filters.push({ field: "object_id", value: where.object_id });
			}
			const { rows, hasMore } = await cursorPage(
				"operator_approvals",
				filters,
				{
					limit,
					startingAfter,
					endingBefore,
				},
			);
			return {
				object: "list" as const,
				data: rows.map(operatorApprovalRecord),
				has_more: hasMore,
			};
		},

		updateOperatorApproval: async (approvalId, patch) => {
			const row = await update(
				"operator_approvals",
				[{ field: "id", value: stripPrefix(approvalId) }],
				patch,
			);
			return row ? operatorApprovalRecord(row) : null;
		},
	};
};
