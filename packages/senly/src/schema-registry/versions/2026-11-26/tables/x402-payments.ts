import { column, defineTable, foreignKey, index, unique } from "@senly/schema";

export const X402_PAYMENT_STATUSES = [
	"VERIFIED",
	"CLAIMED",
	"SETTLING",
	"DELIVERED",
	"UNCONFIRMED",
	"UNDELIVERED",
	"VOIDED",
	"DELIVERY_LOST",
] as const;

export const x402PaymentSchema = defineTable(
	"x402_payments",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		paymentIntentId: column.uuid("payment_intent_id").notNull(),
		attemptId: column.uuid("attempt_id").notNull(),
		network: column.string("network", { length: 64 }).notNull(),
		assetId: column.string("asset_id", { length: 128 }).notNull(),
		payer: column.string("payer", { length: 128 }).notNull(),
		nonce: column.string("nonce", { length: 66 }).notNull(),
		resourceUrl: column.text("resource_url").notNull(),
		resourceUrlHash: column
			.string("resource_url_hash", { length: 64 })
			.notNull(),
		method: column.string("method", { length: 16 }).notNull(),
		paymentIdentifier: column.string("payment_identifier", { length: 128 }),
		requestFingerprint: column
			.string("request_fingerprint", { length: 64 })
			.notNull(),
		facilitatorTransaction: column.string("facilitator_transaction", {
			length: 128,
		}),
		status: column
			.enum("status", X402_PAYMENT_STATUSES, {
				enumName: "x402_payment_status",
			})
			.default("VERIFIED")
			.notNull(),
		sendStatus: column
			.enum(
				"send_status",
				[
					"not_sent",
					"sent",
					"outcome_unknown",
					"answered",
					"exhausted",
				] as const,
				{ enumName: "provider_request_status" },
			)
			.default("not_sent")
			.notNull(),
		claimedUntil: column.timestamptz("claimed_until"),
		deliveredAt: column.timestamptz("delivered_at"),
		keptAt: column.timestamptz("kept_at"),
		customerId: column.uuid("customer_id"),
		agentIdentityId: column.uuid("agent_identity_id"),
		authorizationPolicyId: column.uuid("authorization_policy_id"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		x402PaymentsAuthorizationKey: unique("x402_payments_authorization_key").on(
			table.network,
			table.assetId,
			table.payer,
			table.nonce,
		),
		x402PaymentsIdentifierKey: unique("x402_payments_identifier_key")
			.on(table.resourceUrlHash, table.paymentIdentifier)
			.when(table.paymentIdentifier.isNotNull()),
		x402PaymentsAttemptKey: unique("x402_payments_attempt_key").on(
			table.attemptId,
		),
		x402PaymentsIntentIdx: index("x402_payments_intent_idx").on(
			table.paymentIntentId,
		),
		x402PaymentsStatusIdx: index("x402_payments_status_idx").on(
			table.status,
			table.createdAt,
		),
		x402PaymentsIntentFk: foreignKey("x402_payments_intent_fk")
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("restrict"),
		x402PaymentsAttemptFk: foreignKey("x402_payments_attempt_fk")
			.columns(table.attemptId)
			.references((schema) => schema.paymentAttemptSchema!.id!)
			.onDelete("restrict"),
		x402PaymentsCustomerFk: foreignKey("x402_payments_customer_fk")
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("set_null"),
		x402PaymentsAgentIdentityFk: foreignKey("x402_payments_agent_identity_fk")
			.columns(table.agentIdentityId)
			.references((schema) => schema.agentIdentitySchema!.id!)
			.onDelete("set_null"),
		x402PaymentsAuthorizationPolicyFk: foreignKey(
			"x402_payments_authorization_policy_fk",
		)
			.columns(table.authorizationPolicyId)
			.references((schema) => schema.agentAuthorizationPolicySchema!.id!)
			.onDelete("set_null"),
	}),
);
