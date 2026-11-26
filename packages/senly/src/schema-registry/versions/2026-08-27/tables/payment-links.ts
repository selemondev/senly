import {
	check,
	column,
	defineTable,
	foreignKey,
	index,
	unique,
} from "@senly/schema";

export const paymentLinkSchema = defineTable(
	"payment_links",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		publicToken: column.string("public_token", { length: 255 }).notNull(),
		mode: column
			.enum("mode", ["PAYMENT", "SUBSCRIPTION"] as const, {
				enumName: "checkout_session",
			})
			.notNull(),
		active: column.boolean("active").default(true).notNull(),
		lineItems: column.json("line_items").notNull(),
		successUrl: column.string("success_url", { length: 2048 }).notNull(),
		cancelUrl: column.string("cancel_url", { length: 2048 }).notNull(),
		checkoutBaseUrl: column
			.string("checkout_base_url", { length: 2048 })
			.notNull(),
		checkoutPath: column.string("checkout_path", { length: 2048 }),
		url: column.string("url", { length: 2048 }).notNull(),
		allowPromotionCodes: column
			.boolean("allow_promotion_codes")
			.default(false)
			.notNull(),
		trialPeriodDays: column.integer("trial_period_days"),
		purchaseLimit: column.integer("purchase_limit"),
		endsAt: column.timestamptz("ends_at"),
		metadata: column.json("metadata"),
		testClockId: column.uuid("test_clock_id"),
		currency: column.string("currency", { length: 3 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		paymentLinksCurrencyCheck: check(
			"payment_links_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		paymentLinksPublicTokenIdxUnique: unique(
			"payment_links_public_token_idx",
		).on(table.publicToken),
		paymentLinksActiveIdxIndex: index("payment_links_active_idx").on(
			table.active,
		),
		paymentLinksTestClockIdTestClocksIdFk0ForeignKey: foreignKey(
			"payment_links_test_clock_id_test_clocks_id_fk_0",
		)
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
	}),
);
