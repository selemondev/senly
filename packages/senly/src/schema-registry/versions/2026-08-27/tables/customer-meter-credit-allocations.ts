import {
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	positive,
	unique,
} from "@senly/schema";

export const customerMeterCreditAllocationSchema = defineTable(
	"customer_meter_credit_allocations",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		consumptionId: column.uuid("consumption_id").notNull(),
		customerMeterCreditId: column.uuid("customer_meter_credit_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		meterId: column.uuid("meter_id").notNull(),
		amount: column.bigint("amount").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		customerMeterCreditAllocationsConsumptionCreditUnique: unique(
			"customer_meter_credit_allocations_consumption_credit_idx",
		).on(table.consumptionId, table.customerMeterCreditId),
		customerMeterCreditAllocationsCreditIdx: index(
			"customer_meter_credit_allocations_credit_idx",
		).on(table.customerMeterCreditId),
		customerMeterCreditAllocationsAmountCheck: positive(
			"customer_meter_credit_allocations_amount_check",
			table.amount,
		),
		customerMeterCreditAllocationsConsumptionFk: foreignKey(
			"customer_meter_credit_allocations_consumption_fk",
		)
			.columns(table.consumptionId)
			.references((schema) => schema.customerMeterCreditConsumptionSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditAllocationsCreditFk: foreignKey(
			"customer_meter_credit_allocations_credit_fk",
		)
			.columns(table.customerMeterCreditId)
			.references((schema) => schema.customerMeterCreditSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditAllocationsCustomerFk: foreignKey(
			"customer_meter_credit_allocations_customer_fk",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditAllocationsMeterFk: foreignKey(
			"customer_meter_credit_allocations_meter_fk",
		)
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditAllocationsImmutable: immutable(),
	}),
);
