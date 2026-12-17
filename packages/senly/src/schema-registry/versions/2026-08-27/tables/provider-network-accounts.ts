import { column, defineTable } from "@senly/schema";

export const providerNetworkAccountSchema = defineTable(
	"provider_network_accounts",
	{
		provider: column.string("provider", { length: 64 }).primaryKey(),
		network: column.string("network", { length: 64 }).primaryKey(),
		account: column.string("account", { length: 128 }).notNull(),
		acceptedAt: column.timestamptz("accepted_at").defaultNow().notNull(),
		acceptedBy: column.string("accepted_by", { length: 64 }),
	},
);
