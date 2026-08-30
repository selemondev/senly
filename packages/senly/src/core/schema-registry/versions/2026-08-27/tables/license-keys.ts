/**
 * Version snapshot: 2026-08-27
 * Table: license_keys
 *
 * Source of truth for `licenseKeySchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	positiveWhenPresent,
	unique,
} from "@senly/schema";

export const licenseKeySchema = defineTable(
	"license_keys",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		benefitGrantId: column.uuid("benefit_grant_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		key: column.string("key", { length: 255 }).notNull(),
		displayKey: column.string("display_key", { length: 64 }).notNull(),
		status: column
			.enum("status", ["GRANTED", "REVOKED", "DISABLED"] as const, {
				enumName: "license_key_status",
			})
			.default("GRANTED")
			.notNull(),
		limitActivations: column.integer("limit_activations"),
		usage: column.integer("usage").default(0).notNull(),
		limitUsage: column.integer("limit_usage"),
		validations: column.integer("validations").default(0).notNull(),
		lastValidatedAt: column.timestamptz("last_validated_at"),
		expiresAt: column.timestamptz("expires_at"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		licenseKeysCustomerIdxIndex: index("license_keys_customer_idx").on(
			table.customerId,
		),
		licenseKeysBenefitGrantIdxIndex: index("license_keys_benefit_grant_idx").on(
			table.benefitGrantId,
		),
		licenseKeysKeyIdxUnique: unique("license_keys_key_idx").on(table.key),
		licenseKeysLimitActivationsCheck: positiveWhenPresent(
			"license_keys_limit_activations_check",
			table.limitActivations,
		),
		licenseKeysUsageCheck: nonNegative("license_keys_usage_check", table.usage),
		licenseKeysLimitUsageCheck: positiveWhenPresent(
			"license_keys_limit_usage_check",
			table.limitUsage,
		),
		licenseKeysValidationsCheck: nonNegative(
			"license_keys_validations_check",
			table.validations,
		),
		licenseKeysBenefitGrantIdBenefitGrantsIdFk0ForeignKey: foreignKey(
			"license_keys_benefit_grant_id_benefit_grants_id_fk_0",
		)
			.columns(table.benefitGrantId)
			.references((schema) => schema.benefitGrantSchema!.id!)
			.onDelete("restrict"),
		licenseKeysCustomerIdCustomersIdFk1ForeignKey: foreignKey(
			"license_keys_customer_id_customers_id_fk_1",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
