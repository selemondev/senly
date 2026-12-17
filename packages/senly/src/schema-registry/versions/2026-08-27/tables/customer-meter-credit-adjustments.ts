import {
	check,
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	or,
	unique,
} from "@senly/schema";

export const customerMeterCreditAdjustmentSchema = defineTable(
	"customer_meter_credit_adjustments",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		meterId: column.uuid("meter_id").notNull(),
		customerMeterCreditId: column.uuid("customer_meter_credit_id").notNull(),
		amount: column.bigint("amount").notNull(),
		balanceSequence: column.bigint("balance_sequence").notNull(),
		reason: column.string("reason", { length: 50 }).notNull(),
		idempotencyKey: column.string("idempotency_key", { length: 255 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		customerMeterCreditAdjustmentsCustomerMeterIdx: index(
			"customer_meter_credit_adjustments_customer_meter_idx",
		).on(table.customerId, table.meterId, table.createdAt),
		customerMeterCreditAdjustmentsIdempotencyIdxUnique: unique(
			"customer_meter_credit_adjustments_idempotency_idx",
		).on(table.idempotencyKey),
		customerMeterCreditAdjustmentsCreditIdx: index(
			"customer_meter_credit_adjustments_credit_idx",
		).on(table.customerMeterCreditId),
		customerMeterCreditAdjustmentsAmountCheck: check(
			"customer_meter_credit_adjustments_amount_check",
			table.amount.ne(0n),
		),
		customerMeterCreditAdjustmentsReasonCheck: check(
			"customer_meter_credit_adjustments_reason_check",
			or(
				table.reason.eq("benefit_grant_revoked"),
				table.reason.eq("benefit_grant_restored"),
				table.reason.eq("invoice_voided"),
				table.reason.eq("credit_expired"),
			),
		),
		customerMeterCreditAdjustmentsCustomerFk: foreignKey(
			"customer_meter_credit_adjustments_customer_fk",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditAdjustmentsMeterFk: foreignKey(
			"customer_meter_credit_adjustments_meter_fk",
		)
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditAdjustmentsCreditFk: foreignKey(
			"customer_meter_credit_adjustments_credit_fk",
		)
			.columns(table.customerMeterCreditId)
			.references((schema) => schema.customerMeterCreditSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditAdjustmentsImmutable: immutable(),
	}),
);
