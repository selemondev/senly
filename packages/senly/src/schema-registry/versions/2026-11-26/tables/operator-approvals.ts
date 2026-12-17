import { and, check, column, defineTable, index, or } from "@senly/schema";

const OPERATOR_APPROVAL_STATUSES = ["pending", "approved", "canceled"] as const;
const OPERATOR_APPROVAL_KINDS = ["second_actor", "timed_self"] as const;

export const operatorApprovalSchema = defineTable(
	"operator_approvals",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		action: column.string("action", { length: 64 }).notNull(),
		objectType: column.string("object_type", { length: 64 }).notNull(),
		objectId: column.string("object_id", { length: 128 }).notNull(),
		reasons: column.json("reasons").notNull(),
		payload: column.json("payload").notNull(),
		amount: column.bigint("amount"),
		currency: column.string("currency", { length: 3 }),
		status: column
			.enum("status", OPERATOR_APPROVAL_STATUSES, {
				enumName: "operator_approval_status",
			})
			.default("pending")
			.notNull(),
		approvalKind: column.enum("approval_kind", OPERATOR_APPROVAL_KINDS, {
			enumName: "operator_approval_kind",
		}),
		requestedBy: column.string("requested_by", { length: 64 }).notNull(),
		requestedAt: column.timestamptz("requested_at").defaultNow().notNull(),
		selfApproveAfter: column.timestamptz("self_approve_after").notNull(),
		decidedBy: column.string("decided_by", { length: 64 }),
		decidedAt: column.timestamptz("decided_at"),
		result: column.json("result"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		operatorApprovalsStatusRequestedAtIdx: index(
			"operator_approvals_status_requested_at_idx",
		).on(table.status, table.requestedAt),
		operatorApprovalsObjectIdx: index("operator_approvals_object_idx").on(
			table.objectType,
			table.objectId,
			table.status,
		),
		operatorApprovalsCurrencyCheck: check(
			"operator_approvals_currency_check",
			or(table.currency.isNull(), table.currency.matches("^[A-Z]{3}$")),
		),
		operatorApprovalsApprovedFieldsCheck: check(
			"operator_approvals_approved_fields_check",
			or(
				table.status.ne("approved"),
				and(
					table.approvalKind.isNotNull(),
					table.decidedBy.isNotNull(),
					table.decidedAt.isNotNull(),
				),
			),
		),
	}),
);
