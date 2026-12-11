import { column, defineTable, index, unique } from "@senly/schema";

export const telegramCustomerLinksSchema = defineTable(
	"telegram_customer_links",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		customerId: column.string("customer_id", { length: 64 }).notNull(),
		telegramUserId: column.string("telegram_user_id", { length: 64 }).notNull(),
		username: column.string("username", { length: 128 }),
		phoneNumber: column.string("phone_number", { length: 32 }),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		userUnique: unique("telegram_customer_links_user_unique").on(
			table.telegramUserId,
		),
		customerUnique: unique("telegram_customer_links_customer_unique").on(
			table.customerId,
		),
	}),
);

export const telegramLinkTokensSchema = defineTable(
	"telegram_link_tokens",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		tokenHash: column.string("token_hash", { length: 64 }).notNull(),
		customerId: column.string("customer_id", { length: 64 }).notNull(),
		expiresAt: column.timestamptz("expires_at").notNull(),
		consumedAt: column.timestamptz("consumed_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		tokenHashUnique: unique("telegram_link_tokens_hash_unique").on(
			table.tokenHash,
		),
		customerIdx: index("telegram_link_tokens_customer_idx").on(
			table.customerId,
		),
	}),
);

export const telegramBenefitChannelsSchema = defineTable(
	"telegram_benefit_channels",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		benefitId: column.string("benefit_id", { length: 64 }).notNull(),
		chatId: column.string("chat_id", { length: 64 }).notNull(),
		title: column.string("title", { length: 255 }),
		removeOnRevoke: column.boolean("remove_on_revoke"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		benefitUnique: unique("telegram_benefit_channels_benefit_unique").on(
			table.benefitId,
		),
		chatIdx: index("telegram_benefit_channels_chat_idx").on(table.chatId),
	}),
);

export const telegramChannelGrantsSchema = defineTable(
	"telegram_channel_grants",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		benefitGrantId: column.string("benefit_grant_id", { length: 64 }).notNull(),
		benefitId: column.string("benefit_id", { length: 64 }).notNull(),
		customerId: column.string("customer_id", { length: 64 }).notNull(),
		chatId: column.string("chat_id", { length: 64 }).notNull(),
		telegramUserId: column.string("telegram_user_id", { length: 64 }),
		inviteUrl: column.string("invite_url", { length: 255 }),
		status: column
			.enum(
				"status",
				["pending_link", "invited", "joined", "revoked", "failed"] as const,
				{ enumName: "telegram_grant_status" },
			)
			.default("pending_link")
			.notNull(),
		failureReason: column.string("failure_reason", { length: 500 }),
		expiresAt: column.timestamptz("expires_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		grantChatUnique: unique("telegram_channel_grants_grant_chat_unique").on(
			table.benefitGrantId,
			table.chatId,
		),
		customerStatusIdx: index("telegram_channel_grants_customer_status_idx").on(
			table.customerId,
			table.status,
		),
	}),
);

export const telegramInboundUpdatesSchema = defineTable(
	"telegram_inbound_updates",
	{
		updateId: column.bigint("update_id").primaryKey(),
		receivedAt: column.timestamptz("received_at").defaultNow().notNull(),
	},
);

export const telegramTables = {
	telegram_customer_links: telegramCustomerLinksSchema,
	telegram_link_tokens: telegramLinkTokensSchema,
	telegram_benefit_channels: telegramBenefitChannelsSchema,
	telegram_channel_grants: telegramChannelGrantsSchema,
	telegram_inbound_updates: telegramInboundUpdatesSchema,
};
