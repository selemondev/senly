/**
 * Version snapshot: 2026-08-27
 * Table: license_key_activations
 *
 * Source of truth for `licenseKeyActivationSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, foreignKey, index, unique } from "@senly/schema";

export const licenseKeyActivationSchema = defineTable(
	"license_key_activations",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		licenseKeyId: column.uuid("license_key_id").notNull(),
		label: column.string("label", { length: 255 }).notNull(),
		conditions: column.json("conditions").default({}).notNull(),
		meta: column.json("meta").default({}).notNull(),
		deleted: column.boolean("deleted").default(false).notNull(),
		deletedAt: column.timestamptz("deleted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		licenseKeyActivationsLicenseKeyIdxIndex: index(
			"license_key_activations_license_key_idx",
		).on(table.licenseKeyId),
		licenseKeyActivationsLabelIdxUnique: unique(
			"license_key_activations_label_idx",
		)
			.on(table.licenseKeyId, table.label)
			.when(table.deleted.eq(false)),
		licenseKeyActivationsLicenseKeyIdLicenseKeysIdFk0ForeignKey: foreignKey(
			"license_key_activations_license_key_id_license_keys_id_fk_0",
		)
			.columns(table.licenseKeyId)
			.references((schema) => schema.licenseKeySchema!.id!)
			.onDelete("cascade"),
	}),
);
