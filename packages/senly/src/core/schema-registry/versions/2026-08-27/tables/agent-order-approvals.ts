import {
	check,
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	unique,
} from "@senly/schema";

export const agentOrderApprovalSchema = defineTable(
	"agent_order_approvals",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		agentOrderId: column.uuid("agent_order_id").notNull(),
		approvedByType: column
			.string("approved_by_type", { length: 50 })
			.default("human")
			.notNull(),
		approvedById: column.string("approved_by_id", { length: 255 }).notNull(),
		metadata: column.json("metadata").default({}).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		agentOrderApprovalsOrderCreatedIdx: index(
			"agent_order_approvals_order_created_idx",
		).on(table.agentOrderId, table.createdAt),
		agentOrderApprovalsOrderApproverUnique: unique(
			"agent_order_approvals_order_approver_idx",
		).on(table.agentOrderId, table.approvedById),
		agentOrderApprovalsTypeCheck: check(
			"agent_order_approvals_type_check",
			table.approvedByType.eq("human"),
		),
		agentOrderApprovalsOrderFk: foreignKey("agent_order_approvals_order_id_fk")
			.columns(table.agentOrderId)
			.references((schema) => schema.agentOrderSchema!.id!)
			.onDelete("restrict"),
		agentOrderApprovalsImmutable: immutable(),
	}),
);
