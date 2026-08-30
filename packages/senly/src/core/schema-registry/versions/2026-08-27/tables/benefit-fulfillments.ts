/**
 * Version snapshot: 2026-08-27
 * Table: benefit_fulfillments
 *
 * Source of truth for `benefitFulfillmentSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	requiredWhen,
	unique,
} from "@senly/schema";

export const benefitFulfillmentSchema = defineTable(
	"benefit_fulfillments",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		benefitGrantId: column.uuid("benefit_grant_id").notNull(),
		provider: column
			.enum(
				"provider",
				["DISCORD", "GITHUB_REPOSITORY", "SLACK_CONNECT"] as const,
				{ enumName: "benefit_fulfillment_provider" },
			)
			.notNull(),
		status: column
			.enum("status", ["PENDING", "DELIVERED", "FAILED"] as const, {
				enumName: "benefit_fulfillment_status",
			})
			.default("PENDING")
			.notNull(),
		// Provider-side identifier for the delivered artifact (e.g. Discord user id,
		// GitHub invitation id, Slack invite id) — used for idempotent revoke.
		externalRef: column.text("external_ref"),
		attempts: column.integer("attempts").default(0).notNull(),
		lastError: column.text("last_error"),
		deliveredAt: column.timestamptz("delivered_at"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		benefitFulfillmentsGrantIdxIndex: index(
			"benefit_fulfillments_grant_idx",
		).on(table.benefitGrantId),
		benefitFulfillmentsStatusIdxIndex: index(
			"benefit_fulfillments_status_idx",
		).on(table.status),
		// One fulfillment row per (grant, provider): idempotent creation on regrant.
		benefitFulfillmentsGrantProviderIdxUnique: unique(
			"benefit_fulfillments_grant_provider_idx",
		).on(table.benefitGrantId, table.provider),
		benefitFulfillmentsAttemptsCheck: nonNegative(
			"benefit_fulfillments_attempts_check",
			table.attempts,
		),
		benefitFulfillmentsDeliveredAtCheck: requiredWhen(
			"benefit_fulfillments_delivered_at_check",
			{
				when: table.status.eq("DELIVERED"),
				require: table.deliveredAt,
			},
		),
		benefitFulfillmentsBenefitGrantIdBenefitGrantsIdFk0ForeignKey: foreignKey(
			"benefit_fulfillments_benefit_grant_id_benefit_grants_id_fk_0",
		)
			.columns(table.benefitGrantId)
			.references((schema) => schema.benefitGrantSchema!.id!)
			.onDelete("restrict"),
	}),
);
