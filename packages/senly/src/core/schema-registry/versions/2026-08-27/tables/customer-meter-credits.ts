/**
 * Version snapshot: 2026-08-27
 * Table: customer_meter_credits
 *
 * Source of truth for `customerMeterCreditSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	positive,
} from "@senly/schema";

export const customerMeterCreditSchema = defineTable(
	"customer_meter_credits",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		meterId: column.uuid("meter_id").notNull(),
		amount: column.integer("amount").notNull(),
		benefitGrantId: column.uuid("benefit_grant_id"),
		description: column.text("description"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		customerMeterCreditsCustomerMeterIdxIndex: index(
			"customer_meter_credits_customer_meter_idx",
		).on(table.customerId, table.meterId),
		customerMeterCreditsBenefitGrantIdxIndex: index(
			"customer_meter_credits_benefit_grant_idx",
		).on(table.benefitGrantId),
		customerMeterCreditsAmountCheck: positive(
			"customer_meter_credits_amount_check",
			table.amount,
		),
		customerMeterCreditsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"customer_meter_credits_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditsMeterIdMetersIdFk1ForeignKey: foreignKey(
			"customer_meter_credits_meter_id_meters_id_fk_1",
		)
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditsBenefitGrantIdBenefitGrantsIdFk2ForeignKey: foreignKey(
			"customer_meter_credits_benefit_grant_id_benefit_grants_id_fk_2",
		)
			.columns(table.benefitGrantId)
			.references((schema) => schema.benefitGrantSchema!.id!)
			.onDelete("set_null"),
		// Credits are granted units of liability: inserted when a grant wins its
		// CAS, never revised. immutable() makes that a database guarantee rather
		// than a convention.
		customerMeterCreditsImmutable: immutable(),
	}),
);
