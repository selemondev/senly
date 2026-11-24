import { column, defineTable, unique } from "@senly/schema";

const PROVIDER_WATCH_CURSOR_STATUSES = ["ACTIVE", "PAUSED", "FAILING"] as const;

export const providerWatchCursorSchema = defineTable(
	"provider_watch_cursors",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		provider: column.string("provider", { length: 64 }).notNull(),
		network: column.string("network", { length: 64 }).notNull(),
		account: column.string("account", { length: 128 }).notNull(),
		stream: column.string("stream", { length: 64 }).notNull(),
		status: column
			.enum("status", PROVIDER_WATCH_CURSOR_STATUSES, {
				enumName: "provider_watch_cursor_status",
			})
			.default("ACTIVE")
			.notNull(),
		positionOrder: column
			.decimal("position_order", { precision: 38, scale: 0 })
			.notNull(),
		positionToken: column.text("position_token").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		providerWatchCursorStreamIdx: unique("provider_watch_cursor_stream_idx").on(
			table.provider,
			table.network,
			table.account,
			table.stream,
		),
	}),
);
