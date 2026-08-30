/**
 * Version snapshot: 2026-08-27
 * Table: benefit_oauth_links
 *
 * Source of truth for `benefitOauthLinkSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, foreignKey, index, unique } from "@senly/schema";

export const benefitOauthLinkSchema = defineTable(
	"benefit_oauth_links",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		provider: column
			.enum("provider", ["DISCORD", "GITHUB_REPOSITORY"] as const, {
				enumName: "benefit_oauth_provider",
			})
			.notNull(),
		externalId: column.string("external_id", { length: 255 }).notNull(),
		externalUsername: column.string("external_username", { length: 255 }),
		accessToken: column.text("access_token"),
		refreshToken: column.text("refresh_token"),
		scopes: column.text("scopes"),
		expiresAt: column.timestamptz("expires_at"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		benefitOauthLinksCustomerIdxIndex: index(
			"benefit_oauth_links_customer_idx",
		).on(table.customerId),
		// One identity per (customer, provider): reused across renewals + benefits.
		benefitOauthLinksCustomerProviderIdxUnique: unique(
			"benefit_oauth_links_customer_provider_idx",
		).on(table.customerId, table.provider),
		benefitOauthLinksCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"benefit_oauth_links_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
