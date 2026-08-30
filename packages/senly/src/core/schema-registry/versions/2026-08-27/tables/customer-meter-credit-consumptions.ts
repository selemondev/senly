/**
 * Version snapshot: 2026-08-27
 * Table: customer_meter_credit_consumptions
 *
 * Source of truth for `customerMeterCreditConsumptionSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	positive,
	unique,
} from "@senly/schema";

export const customerMeterCreditConsumptionSchema = defineTable(
	"customer_meter_credit_consumptions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		meterId: column.uuid("meter_id").notNull(),
		invoiceId: column.uuid("invoice_id").notNull(),
		amount: column.integer("amount").notNull(),
		idempotencyKey: column.string("idempotency_key", { length: 255 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		customerMeterCreditConsumptionsCustomerMeterIdxIndex: index(
			"customer_meter_credit_consumptions_customer_meter_idx",
		).on(table.customerId, table.meterId, table.createdAt),
		customerMeterCreditConsumptionsInvoiceIdxIndex: index(
			"customer_meter_credit_consumptions_invoice_idx",
		).on(table.invoiceId),
		customerMeterCreditConsumptionsIdempotencyIdxUnique: unique(
			"customer_meter_credit_consumptions_idempotency_idx",
		).on(table.idempotencyKey),
		customerMeterCreditConsumptionsAmountCheck: positive(
			"customer_meter_credit_consumptions_amount_check",
			table.amount,
		),
		customerMeterCreditConsumptionsCustomerFk: foreignKey(
			"customer_meter_credit_consumptions_customer_fk",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditConsumptionsMeterFk: foreignKey(
			"customer_meter_credit_consumptions_meter_fk",
		)
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditConsumptionsInvoiceFk: foreignKey(
			"customer_meter_credit_consumptions_invoice_fk",
		)
			.columns(table.invoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditConsumptionsImmutable: immutable(),
	}),
);
