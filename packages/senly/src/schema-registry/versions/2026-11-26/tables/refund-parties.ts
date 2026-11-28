import { column, defineTable, foreignKey, index, unique } from "@senly/schema";

export const refundPartySchema = defineTable(
	"refund_parties",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		refundId: column.uuid("refund_id").notNull(),
		role: column.string("role", { length: 32 }).notNull(),
		payerType: column.string("payer_type", { length: 32 }).notNull(),
		payerIdentifier: column
			.string("payer_identifier", { length: 255 })
			.notNull(),
		payerHash: column.string("payer_hash", { length: 64 }),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		refundPartiesRefundIdx: index("refund_parties_refund_idx").on(
			table.refundId,
		),
		refundPartiesRefundRoleIdx: unique("refund_parties_refund_role_idx").on(
			table.refundId,
			table.role,
		),
		refundPartiesPayerTypeIdx: index("refund_parties_payer_type_idx").on(
			table.payerType,
			table.createdAt,
		),
		refundPartiesRefundIdFk: foreignKey("refund_parties_refund_id_fk")
			.columns(table.refundId)
			.references((schema) => schema.refundSchema!.id!)
			.onDelete("restrict"),
	}),
);
