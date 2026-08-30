/**
 * Version snapshot: 2026-08-27
 * Table: benefit_files
 *
 * Source of truth for `benefitFileSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	unique,
} from "@senly/schema";

export const benefitFileSchema = defineTable(
	"benefit_files",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		benefitId: column.uuid("benefit_id").notNull(),
		// Bounded to fit the portable unique-key ceilings (500 * 4B + 2 bytes).
		storageKey: column.string("storage_key", { length: 500 }).notNull(),
		filename: column.string("filename", { length: 512 }).notNull(),
		size: column.bigint("size").notNull(),
		contentType: column.string("content_type", { length: 255 }),
		checksum: column.string("checksum", { length: 128 }),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		benefitFilesBenefitIdxIndex: index("benefit_files_benefit_idx").on(
			table.benefitId,
		),
		benefitFilesBenefitStorageKeyIdxUnique: unique(
			"benefit_files_benefit_storage_key_idx",
		).on(table.benefitId, table.storageKey),
		benefitFilesSizeCheck: nonNegative("benefit_files_size_check", table.size),
		benefitFilesBenefitIdBenefitsIdFk0ForeignKey: foreignKey(
			"benefit_files_benefit_id_benefits_id_fk_0",
		)
			.columns(table.benefitId)
			.references((schema) => schema.benefitSchema!.id!)
			.onDelete("cascade"),
	}),
);
