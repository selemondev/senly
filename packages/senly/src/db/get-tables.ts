import {
	AgentIdentityStatus,
	AgentOrderStatus,
	AgentQuoteStatus,
	AuditAction,
	AuditActor,
	BillingInterval,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	InvoiceStatus,
	Model,
	PaymentIntentStatus,
	Price,
	SubscriptionScheduleStatus,
	SubscriptionStatus,
	Transaction,
	TransactionStatus,
	UsageAggregation,
	WebHookStatus,
	WebHookTrigger,
} from "@senly/shared";
import z from "zod";

import { realClock } from "@/core/context/clock";
import { PARTIAL_PAYMENTS_SETTINGS } from "@/core/invoices/partial-payments";
import type { SenlyDBSchema } from "@/core/types/db/db.interface";

import { mergeCanonicalTableMetadata } from "./canonical-table-metadata";

const dateOutputValidator = { output: z.date() };

const getLegacyTables = (): SenlyDBSchema => {
	return {
		agentIdentities: {
			modelName: "agent_identities",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					required: true,
					input: false,
					returned: true,
					fieldName: "id",
					unique: true,
					validator: { output: z.uuid() },
				},
				name: {
					type: "string",
					required: true,
					fieldName: "name",
					validator: { input: z.string().max(255), output: z.string() },
				},
				externalId: {
					type: "string",
					required: false,
					fieldName: "external_id",
					unique: true,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
					index: true,
				},
				status: {
					type: "string",
					required: true,
					fieldName: "status",
					defaultValue: AgentIdentityStatus.ACTIVE,
					validator: {
						input: z.enum(AgentIdentityStatus).optional(),
						output: z.enum(AgentIdentityStatus),
					},
					index: true,
				},
				metadata: {
					type: "json",
					required: false,
					fieldName: "metadata",
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},
				createdAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "created_at",
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
				updatedAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "updated_at",
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},
		},

		agentAuthorizationPolicies: {
			modelName: "agent_authorization_policies",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					required: true,
					input: false,
					returned: true,
					fieldName: "id",
					unique: true,
					validator: { output: z.uuid() },
				},
				agentIdentityId: {
					type: "uuid",
					required: true,
					fieldName: "agent_identity_id",
					references: {
						model: "agent_identities",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},
				name: {
					type: "string",
					required: true,
					fieldName: "name",
					validator: { input: z.string().max(255), output: z.string() },
				},
				active: {
					type: "boolean",
					required: true,
					fieldName: "active",
					defaultValue: true,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
					index: true,
				},
				maxAmount: {
					type: "number",
					required: true,
					fieldName: "max_amount",
					validator: {
						input: z.number().int().positive(),
						output: z.number().int(),
					},
				},
				allowedProviders: {
					type: "json",
					required: true,
					fieldName: "allowed_providers",
					validator: {
						input: z.array(z.string()).min(1).optional(),
						output: z.array(z.string()),
					},
				},
				requiredApprovals: {
					type: "number",
					required: true,
					fieldName: "required_approvals",
					defaultValue: 1,
					validator: {
						input: z.number().int().min(1).max(10).optional(),
						output: z.number().int(),
					},
				},
				approvalWindowMinutes: {
					type: "number",
					required: true,
					fieldName: "approval_window_minutes",
					defaultValue: 1440,
					validator: {
						input: z.number().int().min(1).max(10080).optional(),
						output: z.number().int(),
					},
				},
				metadata: {
					type: "json",
					required: false,
					fieldName: "metadata",
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},
				createdAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "created_at",
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
				updatedAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "updated_at",
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},
		},

		agentQuotes: {
			modelName: "agent_quotes",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					required: true,
					input: false,
					returned: true,
					fieldName: "id",
					unique: true,
					validator: { output: z.uuid() },
				},
				agentIdentityId: {
					type: "uuid",
					required: true,
					fieldName: "agent_identity_id",
					references: {
						model: "agent_identities",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},
				authorizationPolicyId: {
					type: "uuid",
					required: true,
					fieldName: "authorization_policy_id",
					references: {
						model: "agent_authorization_policies",
						field: "id",
						onDelete: "restrict",
					},
					validator: {
						input: z.uuid(),
						output: z.uuid(),
					},
				},
				customerId: {
					type: "uuid",
					required: true,
					fieldName: "customer_id",
					references: {
						model: "customers",
						field: "id",
						onDelete: "restrict",
					},
					validator: {
						input: z.uuid(),
						output: z.uuid(),
					},
					index: true,
				},
				mode: {
					type: "string",
					required: true,
					fieldName: "mode",
					defaultValue: CheckoutSessionMode.PAYMENT,
					validator: {
						input: z.literal(CheckoutSessionMode.PAYMENT).optional(),
						output: z.literal(CheckoutSessionMode.PAYMENT),
					},
				},
				currency: {
					type: "string",
					required: true,
					fieldName: "currency",
					validator: {
						input: z.enum(Currency),
						output: z.enum(Currency),
					},
				},
				provider: {
					type: "string",
					required: true,
					fieldName: "provider",
				},
				status: {
					type: "string",
					required: true,
					fieldName: "status",
					defaultValue: AgentQuoteStatus.OPEN,
					validator: {
						input: z.enum(AgentQuoteStatus).optional(),
						output: z.enum(AgentQuoteStatus),
					},
					index: true,
				},
				totalAmount: {
					type: "number",
					required: true,
					fieldName: "total_amount",
					validator: {
						input: z.number().int().min(1),
						output: z.number().int(),
					},
				},
				approvalRequired: {
					type: "boolean",
					required: true,
					fieldName: "approval_required",
					defaultValue: true,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},
				lineItems: {
					type: "json",
					required: true,
					fieldName: "line_items",
					validator: { input: z.unknown(), output: z.unknown() },
				},
				expiresAt: {
					type: "date",
					required: true,
					fieldName: "expires_at",
					validator: { input: z.date(), output: z.date() },
					index: true,
				},
				acceptedAt: {
					type: "date",
					required: false,
					fieldName: "accepted_at",
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},
				metadata: {
					type: "json",
					required: false,
					fieldName: "metadata",
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},
				createdAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "created_at",
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
				updatedAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "updated_at",
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},
		},

		agentOrders: {
			modelName: "agent_orders",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					required: true,
					input: false,
					returned: true,
					fieldName: "id",
					unique: true,
					validator: { output: z.uuid() },
				},
				quoteId: {
					type: "uuid",
					required: true,
					fieldName: "quote_id",
					references: {
						model: "agent_quotes",
						field: "id",
						onDelete: "restrict",
					},
					validator: {
						input: z.uuid(),
						output: z.uuid(),
					},
					index: true,
				},
				agentIdentityId: {
					type: "uuid",
					required: true,
					fieldName: "agent_identity_id",
					references: {
						model: "agent_identities",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},
				authorizationPolicyId: {
					type: "uuid",
					required: true,
					fieldName: "authorization_policy_id",
					references: {
						model: "agent_authorization_policies",
						field: "id",
						onDelete: "restrict",
					},
					validator: {
						input: z.uuid(),
						output: z.uuid(),
					},
				},
				customerId: {
					type: "uuid",
					required: true,
					fieldName: "customer_id",
					references: {
						model: "customers",
						field: "id",
						onDelete: "restrict",
					},
					validator: {
						input: z.uuid(),
						output: z.uuid(),
					},
					index: true,
				},
				mode: {
					type: "string",
					required: true,
					fieldName: "mode",
					defaultValue: CheckoutSessionMode.PAYMENT,
					validator: {
						input: z.literal(CheckoutSessionMode.PAYMENT).optional(),
						output: z.literal(CheckoutSessionMode.PAYMENT),
					},
				},
				currency: {
					type: "string",
					required: true,
					fieldName: "currency",
					validator: {
						input: z.enum(Currency),
						output: z.enum(Currency),
					},
				},
				provider: {
					type: "string",
					required: true,
					fieldName: "provider",
				},
				status: {
					type: "string",
					required: true,
					fieldName: "status",
					defaultValue: AgentOrderStatus.REQUIRES_APPROVAL,
					validator: {
						input: z.enum(AgentOrderStatus).optional(),
						output: z.enum(AgentOrderStatus),
					},
					index: true,
				},
				totalAmount: {
					type: "number",
					required: true,
					fieldName: "total_amount",
					validator: {
						input: z.number().int().min(1),
						output: z.number().int(),
					},
				},
				approvalRequired: {
					type: "boolean",
					required: true,
					fieldName: "approval_required",
					defaultValue: true,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},
				requiredApprovals: {
					type: "number",
					required: true,
					fieldName: "required_approvals",
					defaultValue: 1,
					validator: {
						input: z.number().int().min(1).max(10).optional(),
						output: z.number().int(),
					},
				},
				approvalCount: {
					type: "number",
					required: true,
					fieldName: "approval_count",
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},
				approvalExpiresAt: {
					type: "date",
					required: true,
					fieldName: "approval_expires_at",
					validator: { input: z.date(), output: z.date() },
				},
				lineItems: {
					type: "json",
					required: true,
					fieldName: "line_items",
					validator: { input: z.unknown(), output: z.unknown() },
				},
				approvedAt: {
					type: "date",
					required: false,
					fieldName: "approved_at",
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},
				approvedByType: {
					type: "string",
					required: false,
					fieldName: "approved_by_type",
					validator: {
						input: z.string().max(50).optional(),
						output: z.string().optional(),
					},
				},
				approvedById: {
					type: "string",
					required: false,
					fieldName: "approved_by_id",
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},
				rejectedAt: {
					type: "date",
					required: false,
					fieldName: "rejected_at",
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},
				rejectedByType: {
					type: "string",
					required: false,
					fieldName: "rejected_by_type",
					validator: {
						input: z.literal("human").optional(),
						output: z.literal("human").optional(),
					},
				},
				rejectedById: {
					type: "string",
					required: false,
					fieldName: "rejected_by_id",
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},
				rejectionReason: {
					type: "string",
					required: false,
					fieldName: "rejection_reason",
					validator: {
						input: z.string().max(1000).optional(),
						output: z.string().optional(),
					},
				},
				checkoutSessionId: {
					type: "uuid",
					required: false,
					fieldName: "checkout_session_id",
					references: {
						model: "checkout_sessions",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},
				paymentIntentId: {
					type: "uuid",
					required: false,
					fieldName: "payment_intent_id",
					references: {
						model: "payment_intents",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},
				invoiceId: {
					type: "uuid",
					required: false,
					fieldName: "invoice_id",
					references: {
						model: "invoices",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},
				metadata: {
					type: "json",
					required: false,
					fieldName: "metadata",
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},
				createdAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "created_at",
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
				updatedAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "updated_at",
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},
		},

		customers: {
			modelName: "customers",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					required: true,
					fieldName: "id",
					unique: true,
					sortable: true,
				},

				paymentMethodId: {
					type: "string",
					required: false,
					fieldName: "payment_method_id",
					references: {
						model: "payment_methods",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.string().optional(),
						output: z.string().optional(),
					},
					index: true,
				},

				phoneNumber: {
					type: "string",
					required: false,
					fieldName: "phone_number",
					sortable: true,
					validator: {
						input: z.string().max(20).optional(),
						output: z.string().optional(),
					},
				},

				firstName: {
					type: "string",
					required: true,
					fieldName: "first_name",
					sortable: true,
					validator: {
						input: z.string(),
						output: z.string(),
					},
				},

				lastName: {
					type: "string",
					required: false,
					fieldName: "last_name",
					sortable: true,
					validator: {
						input: z.string().optional(),
						output: z.string().optional(),
					},
				},

				email: {
					type: "string",
					required: true,
					fieldName: "email",
					sortable: true,
					validator: {
						input: z.email().max(255),
						output: z.string(),
					},
				},

				externalId: {
					type: "string",
					required: false,
					fieldName: "external_id",
					unique: true,
					validator: {
						input: z.string().max(255).nullable().optional(),
						output: z.string().nullable(),
					},
					index: true,
				},

				metadata: {
					type: "json",
					required: false,
					fieldName: "metadata",
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				deleted: {
					type: "boolean",
					fieldName: "deleted",
					required: true,
					defaultValue: false,
					input: false,
					returned: true,
					validator: { output: z.boolean() },
				},

				deletedAt: {
					type: "date",
					fieldName: "deleted_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				createdAt: {
					type: "date",
					required: true,
					fieldName: "created_at",
					defaultValue: () => realClock.now(),
					sortable: true,
					input: false,
					returned: true,
					validator: dateOutputValidator,
				},

				updatedAt: {
					type: "date",
					required: true,
					fieldName: "updated_at",
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					sortable: true,
					input: false,
					returned: true,
					validator: dateOutputValidator,
				},
			},

			constraints: {
				indexes: [
					{
						name: "customer_phone_number_idx",
						unique: true,
						fields: ["phoneNumber"],
						where: "phone_number IS NOT NULL AND deleted = false",
					},
					{ name: "customer_first_name_idx", fields: ["firstName"] },
					{ name: "customer_email_idx", fields: ["email"] },
					{
						name: "customer_external_id_idx",
						unique: true,
						fields: ["externalId"],
						where: "external_id IS NOT NULL AND deleted = false",
					},
				],
			},

			relations: {
				defaultPaymentMethod: {
					kind: "one",
					model: "payment_methods",
					foreignKey: "paymentMethodId",
				},
				paymentMethods: {
					kind: "many",
					model: "payment_methods",
					foreignKey: "customerId",
				},
				subscriptions: {
					kind: "many",
					model: "subscription",
					foreignKey: "customerId",
				},
				invoices: {
					kind: "many",
					model: "invoice",
					foreignKey: "customerId",
				},
				paymentIntents: {
					kind: "many",
					model: "payment_intent",
					foreignKey: "customerId",
				},
				transactions: {
					kind: "many",
					model: "transactions",
					foreignKey: "customerId",
				},
				discountRedemptions: {
					kind: "many",
					model: "discount_redemptions",
					foreignKey: "customerId",
				},
				checkoutSessions: {
					kind: "many",
					model: "checkout_sessions",
					foreignKey: "customerId",
				},
			},
		},

		payment_methods: {
			modelName: "payment_methods",
			order: 2,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				customerId: {
					type: "uuid",
					fieldName: "customer_id",
					required: true,
					index: true,
					validator: { input: z.uuid(), output: z.uuid() },
					references: {
						model: "customer",
						field: "id",
						onDelete: "restrict",
					},
				},

				paymentProvider: {
					type: "string",
					fieldName: "payment_provider",
					required: true,
					sortable: true,
				},

				payerType: {
					type: "string",
					fieldName: "payer_type",
					required: true,
					validator: { input: z.string().max(32), output: z.string() },
				},

				payerIdentifier: {
					type: "string",
					fieldName: "payer_identifier",
					required: true,
					sortable: true,
					validator: { input: z.string().max(255), output: z.string() },
				},

				payerHash: {
					type: "string",
					fieldName: "payer_hash",
					required: false,
					validator: {
						input: z.string().max(64).nullable().optional(),
						output: z.string().nullable(),
					},
				},

				isDefault: {
					type: "boolean",
					fieldName: "is_default",
					required: true,
					defaultValue: false,
					validator: { input: z.boolean().optional(), output: z.boolean() },
				},

				lastUsedAt: {
					type: "date",
					fieldName: "last_used_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: { input: z.unknown().optional(), output: z.unknown() },
				},

				deleted: {
					type: "boolean",
					fieldName: "deleted",
					required: true,
					defaultValue: false,
					input: false,
					returned: true,
					validator: { output: z.boolean() },
				},

				deletedAt: {
					type: "date",
					fieldName: "deleted_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "payment_method_customer_active_idx",
						fields: ["customerId", "deleted"],
					},
					{
						name: "payment_method_customer_default_idx",
						fields: ["customerId", "isDefault", "deleted"],
					},
					{
						name: "payment_method_customer_payer_idx",
						unique: true,
						fields: ["customerId", "payerType", "payerIdentifier"],
					},
				],
			},

			relations: {
				customer: {
					kind: "one",
					model: "customer",
					foreignKey: "customerId",
				},
				subscriptions: {
					kind: "many",
					model: "subscription",
					foreignKey: "paymentMethodId",
				},
				invoices: {
					kind: "many",
					model: "invoice",
					foreignKey: "paymentMethodId",
				},
			},
		},

		products: {
			modelName: "products",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				name: {
					type: "string",
					fieldName: "name",
					required: true,
					sortable: true,
					validator: { input: z.string().max(255), output: z.string() },
					index: true,
				},

				description: {
					type: "string",
					fieldName: "description",
					required: false,
				},

				type: {
					type: "string",
					fieldName: "type",
					required: false,
				},

				images: {
					type: "string[]",
					fieldName: "images",
					required: true,
					defaultValue: () => [],
					validator: {
						input: z.array(z.string()).default([]),
						output: z.array(z.string()),
					},
				},

				marketingFeatures: {
					type: "json",
					fieldName: "marketing_features",
					required: false,
					validator: {
						input: z.array(z.object({ name: z.string() })).optional(),
						output: z.array(z.object({ name: z.string() })).optional(),
					},
				},

				packageDimensions: {
					type: "json",
					fieldName: "package_dimensions",
					required: false,
					validator: {
						input: z
							.object({
								height: z.number(),
								length: z.number(),
								weight: z.number(),
								width: z.number(),
							})
							.optional(),
						output: z
							.object({
								height: z.number(),
								length: z.number(),
								weight: z.number(),
								width: z.number(),
							})
							.optional(),
					},
				},

				shippable: {
					type: "boolean",
					fieldName: "shippable",
					required: false,
				},

				url: {
					type: "string",
					fieldName: "url",
					required: false,
				},

				active: {
					type: "boolean",
					fieldName: "active",
					required: false,
					defaultValue: true,
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
				},

				defaultPriceId: {
					type: "uuid",
					fieldName: "default_price_id",
					required: false,
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				tax: {
					type: "number",
					fieldName: "tax",
					required: false,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				taxBasisPoints: {
					type: "number",
					fieldName: "tax_basis_points",
					required: false,
					validator: {
						input: z.number().int().min(0).max(10_000).nullable().optional(),
						output: z.number().int().nullable().optional(),
					},
				},

				deleted: {
					type: "boolean",
					fieldName: "deleted",
					required: true,
					defaultValue: false,
					input: false,
					returned: true,
				},

				deletedAt: {
					type: "date",
					fieldName: "deleted_at",
					required: false,
					input: false,
					returned: true,
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
				},
			},

			constraints: {
				indexes: [{ name: "product_name_idx", fields: ["name"] }],
				unique: [{ name: "product_name_unique_idx", fields: ["name"] }],
			},

			relations: {
				prices: {
					kind: "many",
					model: "prices",
					foreignKey: "productId",
				},
			},
		},

		prices: {
			modelName: "prices",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				productId: {
					type: "uuid",
					fieldName: "product_id",
					required: true,
					references: {
						model: "products",
						field: "id",
						onDelete: "restrict",
					},
					validator: {
						input: z.uuid(),
						output: z.uuid(),
					},
					index: true,
				},

				unitAmount: {
					type: "number",
					fieldName: "unit_amount",
					required: false,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				currency: {
					type: "string",
					fieldName: "currency",
					required: true,
					validator: {
						input: z.enum(Currency),
						output: z.enum(Currency),
					},
					sortable: true,
				},

				type: {
					type: "string",
					fieldName: "type",
					required: false,
					defaultValue: Price.ONE_TIME,
					validator: {
						input: z.enum(Price).optional(),
						output: z.enum(Price),
					},
					sortable: true,
				},

				model: {
					type: "string",
					fieldName: "model",
					required: false,
					defaultValue: Model.FLAT,
					validator: {
						input: z.enum(Model).optional(),
						output: z.enum(Model),
					},
					sortable: true,
				},

				billingInterval: {
					type: "string",
					fieldName: "billing_interval",
					required: false,
					validator: {
						input: z.enum(BillingInterval).optional(),
						output: z.enum(BillingInterval).optional(),
					},
					sortable: true,
				},

				billingIntervalCount: {
					type: "number",
					fieldName: "billing_interval_count",
					required: false,
					validator: {
						input: z.number().int().min(1).optional(),
						output: z.number().int().optional(),
					},
				},

				trialPeriodDays: {
					type: "number",
					fieldName: "trial_period_days",
					required: false,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int().optional(),
					},
				},

				usageAggregation: {
					type: "string",
					fieldName: "usage_aggregation",
					required: false,
					validator: {
						input: z.enum(UsageAggregation).optional(),
						output: z.enum(UsageAggregation).optional(),
					},
					sortable: true,
				},

				transformQuantityDivideBy: {
					type: "number",
					fieldName: "transform_quantity_divide_by",
					required: false,
					validator: {
						input: z.number().int().min(1).optional(),
						output: z.number().int().optional(),
					},
				},

				transformQuantityRound: {
					type: "string",
					fieldName: "transform_quantity_round",
					required: false,
					validator: {
						input: z.string().max(10).optional(),
						output: z.string().optional(),
					},
				},

				active: {
					type: "boolean",
					fieldName: "active",
					required: false,
					defaultValue: true,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},

				archivedAt: {
					type: "date",
					fieldName: "archived_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				meterId: {
					type: "uuid",
					fieldName: "meter_id",
					required: false,
					references: {
						model: "meters",
						field: "id",
						onDelete: "restrict",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{ name: "price_product_id_idx", fields: ["productId"] },
					{ name: "price_product_active_idx", fields: ["productId", "active"] },
				],
			},

			relations: {
				product: {
					kind: "one",
					model: "products",
					foreignKey: "productId",
				},
				tiers: {
					kind: "many",
					model: "price_tiers",
					foreignKey: "priceId",
				},
				subscriptionItems: {
					kind: "many",
					model: "subscription_item",
					foreignKey: "priceId",
				},
				invoiceLineItems: {
					kind: "many",
					model: "invoice_line_items",
					foreignKey: "priceId",
				},
				checkoutSessionLineItems: {
					kind: "many",
					model: "checkout_session_line_items",
					foreignKey: "priceId",
				},
			},
		},

		priceTiers: {
			modelName: "price_tiers",
			order: 2,
			fields: {
				id: {
					type: "number",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
				},

				priceId: {
					type: "uuid",
					fieldName: "price_id",
					required: true,
					references: {
						model: "prices",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				upTo: {
					type: "number",
					fieldName: "up_to",
					required: false,
					validator: {
						input: z.number().int().min(1).optional(),
						output: z.number().int().optional(),
					},
				},

				unitAmount: {
					type: "number",
					fieldName: "unit_amount",
					required: true,
					validator: {
						input: z.number().int().min(0),
						output: z.number().int(),
					},
				},

				flatAmount: {
					type: "number",
					fieldName: "flat_amount",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{ name: "price_tiers_price_idx", fields: ["priceId"] },
					{
						name: "price_tiers_price_up_to_idx",
						unique: true,
						fields: ["priceId", "upTo"],
					},
					{
						name: "price_tiers_single_infinity_idx",
						unique: true,
						fields: ["priceId"],
					},
				],
			},

			checks: [
				{
					name: "price_tiers_unit_amount_gte_0",
					kind: "gte",
					field: "unitAmount",
					value: 0,
				},
				{
					name: "price_tiers_flat_amount_gte_0",
					kind: "gte",
					field: "flatAmount",
					value: 0,
				},
			],

			relations: {
				price: {
					kind: "one",
					model: "prices",
					foreignKey: "priceId",
				},
			},
		},

		discounts: {
			modelName: "discounts",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				code: {
					type: "string",
					fieldName: "code",
					required: true,
					sortable: true,
					validator: {
						input: z.string().max(50),
						output: z.string(),
					},
				},

				name: {
					type: "string",
					fieldName: "name",
					required: false,
					sortable: true,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},

				description: {
					type: "string",
					fieldName: "description",
					required: false,
				},

				type: {
					type: "string",
					fieldName: "type",
					required: false,
					defaultValue: Discount.FIXED_AMOUNT,
					validator: {
						input: z.enum(Discount).optional(),
						output: z.enum(Discount),
					},
				},

				value: {
					type: "number",
					fieldName: "value",
					required: true,
					validator: {
						input: z.number().int().min(1),
						output: z.number().int(),
					},
				},

				percentOff: {
					type: "number",
					fieldName: "percent_off",
					required: false,
					validator: {
						input: z.number().int().min(1).max(100).nullable().optional(),
						output: z.number().int().nullable().optional(),
					},
				},

				amountOff: {
					type: "number",
					fieldName: "amount_off",
					required: false,
					validator: {
						input: z.number().int().min(1).nullable().optional(),
						output: z.number().int().nullable().optional(),
					},
				},

				currency: {
					type: "string",
					fieldName: "currency",
					required: false,
					validator: {
						input: z.string().length(3).nullable().optional(),
						output: z.string().length(3).nullable().optional(),
					},
				},

				percentBasisPoints: {
					type: "number",
					fieldName: "percent_basis_points",
					required: false,
					validator: {
						input: z.number().int().min(1).max(10_000).nullable().optional(),
						output: z.number().int().nullable().optional(),
					},
				},

				minimumAmount: {
					type: "number",
					fieldName: "minimum_amount",
					required: true,
					validator: {
						input: z.number().int(),
						output: z.number().int(),
					},
				},

				maximumDiscountAmount: {
					type: "number",
					fieldName: "maximum_discount_amount",
					required: true,
					validator: {
						input: z.number().int(),
						output: z.number().int(),
					},
				},

				maxUses: {
					type: "number",
					fieldName: "max_uses",
					required: false,
					validator: {
						input: z.number().int().min(1).optional(),
						output: z.number().int().optional(),
					},
				},

				maxUsesPerCustomer: {
					type: "number",
					fieldName: "max_uses_per_customer",
					required: false,
					defaultValue: 1,
					validator: {
						input: z.number().int().min(1).optional(),
						output: z.number().int().optional(),
					},
				},

				duration: {
					type: "string",
					fieldName: "duration",
					required: false,
					defaultValue: DiscountDuration.ONCE,
					validator: {
						input: z.enum(DiscountDuration).optional(),
						output: z.enum(DiscountDuration),
					},
				},

				durationInMonths: {
					type: "number",
					fieldName: "duration_in_months",
					required: false,
					validator: {
						input: z.number().int().min(1).optional(),
						output: z.number().int().optional(),
					},
				},

				startsAt: {
					type: "date",
					fieldName: "starts_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				expiresAt: {
					type: "date",
					fieldName: "expires_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				appliesToAllProducts: {
					type: "boolean",
					fieldName: "applies_to_all_products",
					required: true,
					defaultValue: false,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},

				appliesToAllPrices: {
					type: "boolean",
					fieldName: "applies_to_all_prices",
					required: true,
					defaultValue: false,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},

				appliesToAllCustomers: {
					type: "boolean",
					fieldName: "applies_to_all_customers",
					required: true,
					defaultValue: true,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},

				firstTimeCustomerOnly: {
					type: "boolean",
					fieldName: "first_time_customer_only",
					required: true,
					defaultValue: false,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},

				active: {
					type: "boolean",
					fieldName: "active",
					required: true,
					defaultValue: true,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				deleted: {
					type: "boolean",
					fieldName: "deleted",
					required: true,
					defaultValue: false,
					input: false,
					returned: true,
					validator: { output: z.boolean() },
				},

				deletedAt: {
					type: "date",
					fieldName: "deleted_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{ name: "discounts_code_unique_idx", unique: true, fields: ["code"] },
					{ name: "discounts_active_idx", fields: ["active", "deleted"] },
				],
			},

			checks: [
				{
					name: "discounts_value_positive",
					kind: "gt",
					field: "value",
					value: 0,
				},
			],

			relations: {
				products: {
					kind: "many",
					model: "discount_products",
					foreignKey: "discountId",
				},
				prices: {
					kind: "many",
					model: "discount_prices",
					foreignKey: "discountId",
				},
				customers: {
					kind: "many",
					model: "discount_customers",
					foreignKey: "discountId",
				},
				redemptions: {
					kind: "many",
					model: "discount_redemptions",
					foreignKey: "discountId",
				},
				subscriptions: {
					kind: "many",
					model: "subscription",
					foreignKey: "discountId",
				},
				invoiceLineItems: {
					kind: "many",
					model: "invoice_line_items",
					foreignKey: "discountId",
				},
			},
		},

		discountProducts: {
			modelName: "discount_products",
			order: 2,
			fields: {
				id: {
					type: "number",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
				},

				discountId: {
					type: "uuid",
					fieldName: "discount_id",
					required: true,
					references: {
						model: "discounts",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				productId: {
					type: "uuid",
					fieldName: "product_id",
					required: true,
					references: {
						model: "products",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				unique: [
					{
						name: "discount_products_discount_product_idx",
						fields: ["discountId", "productId"],
					},
				],
			},

			relations: {
				discount: {
					kind: "one",
					model: "discounts",
					foreignKey: "discountId",
				},
				product: {
					kind: "one",
					model: "products",
					foreignKey: "productId",
				},
			},
		},

		discountPrices: {
			modelName: "discount_prices",
			order: 2,
			fields: {
				id: {
					type: "number",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
				},

				discountId: {
					type: "uuid",
					fieldName: "discount_id",
					required: true,
					references: {
						model: "discounts",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				priceId: {
					type: "uuid",
					fieldName: "price_id",
					required: true,
					references: {
						model: "prices",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				unique: [
					{
						name: "discount_prices_discount_price_idx",
						fields: ["discountId", "priceId"],
					},
				],
			},

			relations: {
				discount: {
					kind: "one",
					model: "discounts",
					foreignKey: "discountId",
				},
				price: {
					kind: "one",
					model: "prices",
					foreignKey: "priceId",
				},
			},
		},

		discountCustomers: {
			modelName: "discount_customers",
			order: 2,
			fields: {
				id: {
					type: "number",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
				},

				discountId: {
					type: "uuid",
					fieldName: "discount_id",
					required: true,
					references: {
						model: "discounts",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				customerId: {
					type: "uuid",
					fieldName: "customer_id",
					required: true,
					references: {
						model: "customer",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				unique: [
					{
						name: "discount_customers_discount_customer_idx",
						fields: ["discountId", "customerId"],
					},
				],
			},

			relations: {
				discount: {
					kind: "one",
					model: "discounts",
					foreignKey: "discountId",
				},
				customer: {
					kind: "one",
					model: "customer",
					foreignKey: "customerId",
				},
			},
		},

		discountRedemptions: {
			modelName: "discount_redemptions",
			order: 2,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				discountId: {
					type: "uuid",
					fieldName: "discount_id",
					required: true,
					references: {
						model: "discounts",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				customerId: {
					type: "uuid",
					fieldName: "customer_id",
					required: true,
					references: {
						model: "customer",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				invoiceId: {
					type: "uuid",
					fieldName: "invoice_id",
					required: false,
					references: {
						model: "invoice",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},

				subscriptionId: {
					type: "uuid",
					fieldName: "subscription_id",
					required: false,
					references: {
						model: "subscription",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},

				discountAmount: {
					type: "number",
					fieldName: "discount_amount",
					required: true,
					validator: {
						input: z.number().int(),
						output: z.number().int(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "discount_redemptions_discount_idx",
						fields: ["discountId"],
					},
					{
						name: "discount_redemptions_customer_idx",
						fields: ["customerId"],
					},
					{
						name: "discount_redemptions_discount_customer_idx",
						fields: ["discountId", "customerId"],
					},
				],
			},

			relations: {
				discount: {
					kind: "one",
					model: "discounts",
					foreignKey: "discountId",
				},
				customer: {
					kind: "one",
					model: "customer",
					foreignKey: "customerId",
				},
				invoice: {
					kind: "one",
					model: "invoice",
					foreignKey: "invoiceId",
				},
				subscription: {
					kind: "one",
					model: "subscription",
					foreignKey: "subscriptionId",
				},
			},
		},

		subscriptions: {
			modelName: "subscriptions",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				customerId: {
					type: "uuid",
					fieldName: "customer_id",
					required: true,
					references: { model: "customer", field: "id", onDelete: "restrict" },
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				paymentMethodId: {
					type: "uuid",
					fieldName: "payment_method_id",
					required: false,
					references: {
						model: "payment_methods",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				discountId: {
					type: "uuid",
					fieldName: "discount_id",
					required: false,
					references: {
						model: "discounts",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},

				status: {
					type: "string",
					fieldName: "status",
					required: false,
					defaultValue: SubscriptionStatus.INCOMPLETE,
					sortable: true,
					validator: {
						input: z.enum(SubscriptionStatus).optional(),
						output: z.enum(SubscriptionStatus),
					},
					index: true,
				},

				currentPeriodStart: {
					type: "date",
					fieldName: "current_period_start",
					required: true,
					validator: { input: z.date(), output: z.date() },
				},

				currentPeriodEnd: {
					type: "date",
					fieldName: "current_period_end",
					required: true,
					validator: { input: z.date(), output: z.date() },
					index: true,
				},

				trialStart: {
					type: "date",
					fieldName: "trial_start",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				trialEnd: {
					type: "date",
					fieldName: "trial_end",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
					index: true,
				},

				cancelAtPeriodEnd: {
					type: "boolean",
					fieldName: "cancel_at_period_end",
					required: true,
					defaultValue: false,
					validator: { input: z.boolean().optional(), output: z.boolean() },
				},

				canceledAt: {
					type: "date",
					fieldName: "canceled_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				cancelAt: {
					type: "date",
					fieldName: "cancel_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				collectionMethod: {
					type: "string",
					fieldName: "collection_method",
					required: true,
					defaultValue: CollectionMethod.CHARGE_AUTOMATICALLY,
					sortable: true,
					validator: {
						input: z.enum(CollectionMethod).optional(),
						output: z.enum(CollectionMethod),
					},
				},

				daysUntilDue: {
					type: "number",
					fieldName: "days_until_due",
					required: false,
					validator: {
						input: z.number().int().min(1).optional(),
						output: z.number().int().optional(),
					},
				},

				endedAt: {
					type: "date",
					fieldName: "ended_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				pausedAt: {
					type: "date",
					fieldName: "paused_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				resumesAt: {
					type: "date",
					fieldName: "resumes_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "subscriptions_customer_status_idx",
						fields: ["customerId", "status"],
					},
					{
						name: "subscriptions_status_idx",
						fields: ["status"],
					},
					{
						name: "subscriptions_period_end_idx",
						fields: ["currentPeriodEnd", "status"],
					},
					{
						name: "subscriptions_resumes_at_idx",
						fields: ["resumesAt", "status"],
					},
					{
						name: "subscriptions_trial_end_idx",
						fields: ["trialEnd", "status"],
					},
				],
			},

			relations: {
				customer: { kind: "one", model: "customer", foreignKey: "customerId" },
				paymentMethod: {
					kind: "one",
					model: "payment_methods",
					foreignKey: "paymentMethodId",
				},
				discount: {
					kind: "one",
					model: "discounts",
					foreignKey: "discountId",
				},
				items: {
					kind: "many",
					model: "subscription_item",
					foreignKey: "subscriptionId",
				},
				invoices: {
					kind: "many",
					model: "invoice",
					foreignKey: "subscriptionId",
				},
				paymentIntents: {
					kind: "many",
					model: "payment_intent",
					foreignKey: "subscriptionId",
				},
				usageRecords: {
					kind: "many",
					model: "usage_record",
					foreignKey: "subscriptionId",
				},
				schedules: {
					kind: "many",
					model: "subscription_schedule",
					foreignKey: "subscriptionId",
				},
			},
		},

		subscriptionItems: {
			modelName: "subscription_items",
			order: 2,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				subscriptionId: {
					type: "uuid",
					fieldName: "subscription_id",
					required: true,
					references: {
						model: "subscription",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				priceId: {
					type: "uuid",
					fieldName: "price_id",
					required: true,
					references: { model: "prices", field: "id", onDelete: "restrict" },
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				quantity: {
					type: "number",
					fieldName: "quantity",
					required: false,
					defaultValue: 1,
					validator: {
						input: z.number().int().min(1).optional(),
						output: z.number().int(),
					},
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				meterId: {
					type: "uuid",
					fieldName: "meter_id",
					required: false,
					references: {
						model: "meters",
						field: "id",
						onDelete: "restrict",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},

				endedAt: {
					type: "date",
					fieldName: "ended_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				copiedFromItemId: {
					type: "uuid",
					fieldName: "copied_from_item_id",
					required: false,
					references: {
						model: "subscription_item",
						field: "id",
						onDelete: "no action",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "subscription_item_subscription_idx",
						fields: ["subscriptionId"],
					},
					{ name: "subscription_item_price_idx", fields: ["priceId"] },
					{
						name: "subscription_item_copied_from_item_idx",
						fields: ["copiedFromItemId"],
					},
				],
			},

			checks: [
				{
					name: "subscription_items_quantity_gt_0",
					kind: "gt",
					field: "quantity",
					value: 0,
				},
			],

			relations: {
				usageRecords: {
					kind: "many",
					model: "usage_record",
					foreignKey: "subscriptionItemId",
				},
				subscription: {
					kind: "one",
					model: "subscription",
					foreignKey: "subscriptionId",
				},
				price: { kind: "one", model: "prices", foreignKey: "priceId" },
			},
		},

		usageRecords: {
			modelName: "usage_records",
			order: 3,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				subscriptionId: {
					type: "uuid",
					fieldName: "subscription_id",
					required: true,
					references: {
						model: "subscription",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				subscriptionItemId: {
					type: "uuid",
					fieldName: "subscription_item_id",
					required: true,
					references: {
						model: "subscription_item",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				priceId: {
					type: "uuid",
					fieldName: "price_id",
					required: true,
					references: { model: "prices", field: "id", onDelete: "restrict" },
					validator: { input: z.uuid(), output: z.uuid() },
				},

				quantity: {
					type: "number",
					fieldName: "quantity",
					required: true,
					validator: {
						input: z.number().int().min(1),
						output: z.number().int(),
					},
				},

				recordedAt: {
					type: "date",
					fieldName: "recorded_at",
					required: true,
					validator: { input: z.date(), output: z.date() },
					index: true,
				},

				idempotencyKey: {
					type: "string",
					fieldName: "idempotency_key",
					required: false,
					unique: true,
					sortable: true,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().max(255).optional(),
					},
					index: true,
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},

				canceledAt: {
					type: "date",
					fieldName: "canceled_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "usage_records_subscription_idx",
						fields: ["subscriptionId", "recordedAt"],
					},
					{
						name: "usage_records_subscription_item_idx",
						fields: ["subscriptionItemId", "recordedAt"],
					},
					{ name: "usage_records_recorded_at_idx", fields: ["recordedAt"] },
				],
			},

			checks: [
				{
					name: "usage_records_quantity_gte_0",
					kind: "gte",
					field: "quantity",
					value: 0,
				},
			],

			relations: {
				subscription: {
					kind: "one",
					model: "subscription",
					foreignKey: "subscriptionId",
				},
				subscriptionItem: {
					kind: "one",
					model: "subscription_item",
					foreignKey: "subscriptionItemId",
				},
				price: { kind: "one", model: "prices", foreignKey: "priceId" },
			},
		},

		subscriptionSchedules: {
			modelName: "subscription_schedules",
			order: 2,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				subscriptionId: {
					type: "uuid",
					fieldName: "subscription_id",
					required: true,
					references: {
						model: "subscription",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				customerId: {
					type: "uuid",
					fieldName: "customer_id",
					required: true,
					references: {
						model: "customer",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				status: {
					type: "string",
					fieldName: "status",
					required: true,
					defaultValue: SubscriptionScheduleStatus.PENDING,
					sortable: true,
					validator: {
						input: z.enum(SubscriptionScheduleStatus).optional(),
						output: z.enum(SubscriptionScheduleStatus),
					},
					index: true,
				},

				phases: {
					type: "json",
					fieldName: "phases",
					required: true,
					defaultValue: () => [],
					validator: { input: z.unknown(), output: z.unknown() },
				},

				appliedPhases: {
					type: "number",
					fieldName: "applied_phases",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				nextPhaseAt: {
					type: "date",
					fieldName: "next_phase_at",
					required: false,
					validator: {
						input: z.date().nullable().optional(),
						output: z.date().nullable().optional(),
					},
					index: true,
				},

				completedAt: {
					type: "date",
					fieldName: "completed_at",
					required: false,
					validator: {
						input: z.date().nullable().optional(),
						output: z.date().nullable().optional(),
					},
				},

				canceledAt: {
					type: "date",
					fieldName: "canceled_at",
					required: false,
					validator: {
						input: z.date().nullable().optional(),
						output: z.date().nullable().optional(),
					},
				},

				failedAt: {
					type: "date",
					fieldName: "failed_at",
					required: false,
					validator: {
						input: z.date().nullable().optional(),
						output: z.date().nullable().optional(),
					},
				},

				lastError: {
					type: "json",
					fieldName: "last_error",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "subscription_schedule_subscription_idx",
						fields: ["subscriptionId"],
					},
					{
						name: "subscription_schedule_customer_idx",
						fields: ["customerId"],
					},
					{
						name: "subscription_schedule_status_next_phase_idx",
						fields: ["status", "nextPhaseAt"],
					},
					{
						name: "subscription_schedule_pending_idx",
						unique: true,
						fields: ["subscriptionId"],
						where: "status = 'PENDING'",
					},
				],
			},

			relations: {
				subscription: {
					kind: "one",
					model: "subscription",
					foreignKey: "subscriptionId",
				},
				customer: {
					kind: "one",
					model: "customer",
					foreignKey: "customerId",
				},
			},
		},

		invoices: {
			modelName: "invoices",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				number: {
					type: "string",
					fieldName: "number",
					required: false,
					unique: true,
					sortable: true,
					validator: {
						input: z.string().max(20).nullable().optional(),
						output: z.string().nullable(),
					},
					index: true,
				},

				customerId: {
					type: "uuid",
					fieldName: "customer_id",
					required: true,
					references: {
						model: "customer",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				subscriptionId: {
					type: "uuid",
					fieldName: "subscription_id",
					required: false,
					references: {
						model: "subscription",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				paymentMethodId: {
					type: "uuid",
					fieldName: "payment_method_id",
					required: false,
					references: {
						model: "payment_methods",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},

				status: {
					type: "string",
					fieldName: "status",
					required: true,
					defaultValue: InvoiceStatus.DRAFT,
					sortable: true,
					validator: {
						input: z.enum(InvoiceStatus).optional(),
						output: z.enum(InvoiceStatus),
					},
					index: true,
				},

				subtotal: {
					type: "number",
					fieldName: "subtotal",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				tax: {
					type: "number",
					fieldName: "tax",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				discount: {
					type: "number",
					fieldName: "discount",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				total: {
					type: "number",
					fieldName: "total",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().optional(),
						output: z.number().int(),
					},
				},

				amountPaid: {
					type: "number",
					fieldName: "amount_paid",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				amountDue: {
					type: "number",
					fieldName: "amount_due",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().optional(),
						output: z.number().int(),
					},
				},

				periodStart: {
					type: "date",
					fieldName: "period_start",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				periodEnd: {
					type: "date",
					fieldName: "period_end",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				dueDate: {
					type: "date",
					fieldName: "due_date",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
					index: true,
				},

				collectionMethod: {
					type: "string",
					fieldName: "collection_method",
					required: true,
					defaultValue: CollectionMethod.CHARGE_AUTOMATICALLY,
					sortable: true,
					validator: {
						input: z.enum(CollectionMethod).optional(),
						output: z.enum(CollectionMethod),
					},
				},

				autoAdvance: {
					type: "boolean",
					fieldName: "auto_advance",
					required: false,
					defaultValue: true,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},

				attemptCount: {
					type: "number",
					fieldName: "attempt_count",
					required: false,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				nextPaymentAttempt: {
					type: "date",
					fieldName: "next_payment_attempt",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
					index: true,
				},

				partialPayments: {
					type: "string",
					fieldName: "partial_payments",
					required: false,
					validator: {
						input: z.enum(PARTIAL_PAYMENTS_SETTINGS).nullable().optional(),
						output: z.enum(PARTIAL_PAYMENTS_SETTINGS).nullable().optional(),
					},
				},

				customerName: {
					type: "string",
					fieldName: "customer_name",
					required: false,
					sortable: true,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},

				customerEmail: {
					type: "string",
					fieldName: "customer_email",
					required: false,
					sortable: true,
					validator: {
						input: z.string().email().max(255).optional(),
						output: z.string().optional(),
					},
				},

				customerPhone: {
					type: "string",
					fieldName: "customer_phone",
					required: false,
					sortable: true,
					validator: {
						input: z.string().max(20).optional(),
						output: z.string().optional(),
					},
				},

				description: {
					type: "string",
					fieldName: "description",
					required: false,
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				finalizedAt: {
					type: "date",
					fieldName: "finalized_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				vatBasis: {
					type: "string",
					fieldName: "vat_basis",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.string().max(10).optional() },
				},

				paidAt: {
					type: "date",
					fieldName: "paid_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				voidedAt: {
					type: "date",
					fieldName: "voided_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				markedUncollectibleAt: {
					type: "date",
					fieldName: "marked_uncollectible_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{ name: "invoices_number_idx", unique: true, fields: ["number"] },
					{
						name: "invoices_customer_status_idx",
						fields: ["customerId", "status"],
					},
					{ name: "invoices_subscription_idx", fields: ["subscriptionId"] },
					{ name: "invoices_status_idx", fields: ["status"] },
					{
						name: "invoices_due_date_idx",
						fields: ["dueDate", "status"],
					},
					{
						name: "invoices_next_attempt_idx",
						fields: ["nextPaymentAttempt", "status"],
					},
				],
			},

			checks: [
				{
					name: "invoices_amount_paid_gte_0",
					kind: "gte",
					field: "amountPaid",
					value: 0,
				},
			],

			relations: {
				lineItems: {
					kind: "many",
					model: "invoice_line_items",
					foreignKey: "invoiceId",
				},
				paymentIntents: {
					kind: "many",
					model: "payment_intent",
					foreignKey: "invoiceId",
				},
				discountRedemptions: {
					kind: "many",
					model: "discount_redemptions",
					foreignKey: "invoiceId",
				},
				customer: { kind: "one", model: "customer", foreignKey: "customerId" },
				subscription: {
					kind: "one",
					model: "subscription",
					foreignKey: "subscriptionId",
				},
				paymentMethod: {
					kind: "one",
					model: "payment_methods",
					foreignKey: "paymentMethodId",
				},
			},
		},

		invoiceLineItems: {
			modelName: "invoice_line_items",
			order: 2,
			fields: {
				id: {
					type: "number",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
				},

				invoiceId: {
					type: "uuid",
					fieldName: "invoice_id",
					required: true,
					references: {
						model: "invoice",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				subscriptionItemId: {
					type: "uuid",
					fieldName: "subscription_item_id",
					required: false,
					references: {
						model: "subscription_item",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				priceId: {
					type: "uuid",
					fieldName: "price_id",
					required: false,
					references: {
						model: "prices",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				meterId: {
					type: "uuid",
					fieldName: "meter_id",
					required: false,
					references: {
						model: "meters",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},

				discountId: {
					type: "uuid",
					fieldName: "discount_id",
					required: false,
					references: {
						model: "discounts",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},

				description: {
					type: "string",
					fieldName: "description",
					required: true,
					validator: {
						input: z.string(),
						output: z.string(),
					},
				},

				quantity: {
					type: "number",
					fieldName: "quantity",
					required: true,
					validator: {
						input: z.number().int().min(1),
						output: z.number().int(),
					},
				},

				unitAmount: {
					type: "number",
					fieldName: "unit_amount",
					required: true,
					validator: {
						input: z.number().int(),
						output: z.number().int(),
					},
				},

				amount: {
					type: "number",
					fieldName: "amount",
					required: true,
					validator: {
						input: z.number().int(),
						output: z.number().int(),
					},
				},

				discountAmount: {
					type: "number",
					fieldName: "discount_amount",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				taxAmount: {
					type: "number",
					fieldName: "tax_amount",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				periodStart: {
					type: "date",
					fieldName: "period_start",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				periodEnd: {
					type: "date",
					fieldName: "period_end",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{ name: "invoice_line_items_invoice_idx", fields: ["invoiceId"] },
					{
						name: "invoice_line_items_subscription_item_idx",
						fields: ["subscriptionItemId"],
					},
					{ name: "invoice_line_items_price_idx", fields: ["priceId"] },
				],
			},

			checks: [
				{
					name: "invoice_line_items_quantity_gt_0",
					kind: "gt",
					field: "quantity",
					value: 0,
				},
			],

			relations: {
				invoice: { kind: "one", model: "invoice", foreignKey: "invoiceId" },
				subscriptionItem: {
					kind: "one",
					model: "subscription_item",
					foreignKey: "subscriptionItemId",
				},
				price: { kind: "one", model: "prices", foreignKey: "priceId" },
				discount: {
					kind: "one",
					model: "discounts",
					foreignKey: "discountId",
				},
			},
		},

		events: {
			modelName: "events",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				type: {
					type: "string",
					fieldName: "type",
					required: true,
					sortable: true,
					validator: {
						input: z.string().max(100),
						output: z.string(),
					},
					index: true,
				},

				data: {
					type: "json",
					fieldName: "data",
					required: true,
					validator: {
						input: z.unknown(),
						output: z.unknown(),
					},
				},

				objectType: {
					type: "string",
					fieldName: "object_type",
					required: false,
					sortable: true,
					validator: {
						input: z.string().max(50).optional(),
						output: z.string().optional(),
					},
					index: true,
				},

				objectId: {
					type: "string",
					fieldName: "object_id",
					required: false,
					sortable: true,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
					index: true,
				},

				sequence: {
					type: "number",
					fieldName: "sequence",
					required: false,
					sortable: true,
					validator: {
						input: z.number().int().positive().nullable().optional(),
						output: z.number().int().nullable().optional(),
					},
				},

				apiVersion: {
					type: "string",
					fieldName: "api_version",
					required: true,
					sortable: true,
					validator: {
						input: z.string().max(20),
						output: z.string(),
					},
				},

				idempotencyKey: {
					type: "string",
					fieldName: "idempotency_key",
					required: false,
					unique: true,
					sortable: true,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
					index: true,
				},

				deliveryCount: {
					type: "number",
					fieldName: "delivery_count",
					required: true,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				lastDeliveredAt: {
					type: "date",
					fieldName: "last_delivered_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				lastDeliveryStatus: {
					type: "string",
					fieldName: "last_delivery_status",
					required: false,
					sortable: true,
					validator: {
						input: z.string().max(50).optional(),
						output: z.string().optional(),
					},
				},

				successfulDeliveries: {
					type: "number",
					fieldName: "successful_deliveries",
					required: false,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int().optional(),
					},
				},

				failedDeliveries: {
					type: "number",
					fieldName: "failed_deliveries",
					required: false,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int().optional(),
					},
				},

				requestId: {
					type: "string",
					fieldName: "request_id",
					required: false,
					sortable: true,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
					index: true,
				},
			},

			constraints: {
				indexes: [
					{ name: "events_type_idx", fields: ["type"] },
					{
						name: "events_object_idx",
						fields: ["objectType", "objectId"],
					},
					{ name: "events_created_at_idx", fields: ["createdAt"] },
				],
			},

			checks: [
				{
					name: "event_delivery_count_gte_0",
					kind: "gte",
					field: "deliveryCount",
					value: 0,
				},
			],

			relations: {
				webHookDeliveries: {
					kind: "many",
					model: "webhook_delivery",
					foreignKey: "eventId",
				},
				sessionEvents: {
					kind: "many",
					model: "sessions",
					foreignKey: "eventId",
				},
			},
		},

		idempotencyRecords: {
			modelName: "idempotency_records",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},
				scope: {
					type: "string",
					fieldName: "scope",
					required: true,
					sortable: true,
					validator: { input: z.string().max(100), output: z.string() },
					index: true,
				},
				key: {
					type: "string",
					fieldName: "key",
					required: true,
					sortable: true,
					validator: { input: z.string().max(255), output: z.string() },
					index: true,
				},
				requestHash: {
					type: "string",
					fieldName: "request_hash",
					required: true,
					validator: { input: z.string().max(128), output: z.string() },
				},
				status: {
					type: "string",
					fieldName: "status",
					required: true,
					sortable: true,
					validator: { input: z.string().max(20), output: z.string() },
					index: true,
				},
				responseBody: {
					type: "string",
					fieldName: "response_body",
					required: false,
					validator: {
						input: z.string().optional(),
						output: z.string().optional(),
					},
				},
				responseStatus: {
					type: "number",
					fieldName: "response_status",
					required: false,
					validator: {
						input: z.number().int().optional(),
						output: z.number().int().optional(),
					},
				},
				errorBody: {
					type: "string",
					fieldName: "error_body",
					required: false,
					validator: {
						input: z.string().optional(),
						output: z.string().optional(),
					},
				},
				lockedUntil: {
					type: "date",
					fieldName: "locked_until",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},
				completedAt: {
					type: "date",
					fieldName: "completed_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},
				failedAt: {
					type: "date",
					fieldName: "failed_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},
				expiresAt: {
					type: "date",
					fieldName: "expires_at",
					required: true,
					sortable: true,
					validator: { input: z.date(), output: z.date() },
					index: true,
				},
				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: dateOutputValidator,
				},
				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: dateOutputValidator,
				},
			},
		},

		providerEventRecords: {
			modelName: "provider_event_records",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},
				provider: {
					type: "string",
					fieldName: "provider",
					required: true,
					sortable: true,
					validator: { input: z.string().max(50), output: z.string() },
					index: true,
				},
				providerAccountId: {
					type: "string",
					fieldName: "provider_account_id",
					required: true,
					sortable: true,
					validator: { input: z.string().max(255), output: z.string() },
					index: true,
				},
				eventId: {
					type: "string",
					fieldName: "event_id",
					required: true,
					sortable: true,
					validator: { input: z.string().max(255), output: z.string() },
					index: true,
				},
				eventType: {
					type: "string",
					fieldName: "event_type",
					required: true,
					sortable: true,
					validator: { input: z.string().max(100), output: z.string() },
				},
				paymentIntentId: {
					type: "uuid",
					fieldName: "payment_intent_id",
					required: false,
					references: {
						model: "payment_intents",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},
				checkoutSessionId: {
					type: "uuid",
					fieldName: "checkout_session_id",
					required: false,
					references: {
						model: "checkout_sessions",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},
				rawPayload: {
					type: "string",
					fieldName: "raw_payload",
					required: true,
					validator: { input: z.string(), output: z.string() },
				},
				payloadHash: {
					type: "string",
					fieldName: "payload_hash",
					required: true,
					validator: { input: z.string().max(128), output: z.string() },
				},
				status: {
					type: "string",
					fieldName: "status",
					required: true,
					sortable: true,
					validator: { input: z.string().max(20), output: z.string() },
					index: true,
				},
				processedAt: {
					type: "date",
					fieldName: "processed_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
				},
				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: dateOutputValidator,
				},
				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: dateOutputValidator,
				},
			},
		},

		webHookEndpoints: {
			modelName: "webhook_endpoints",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				url: {
					type: "string",
					fieldName: "url",
					required: true,
					unique: true,
					validator: {
						input: z.string().url().max(2048),
						output: z.string(),
					},
					index: true,
				},

				description: {
					type: "string",
					fieldName: "description",
					required: false,
				},

				enabledEvents: {
					type: "json",
					fieldName: "enabled_events",
					required: true,
					validator: {
						input: z.array(z.string()),
						output: z.array(z.string()),
					},
				},

				isActive: {
					type: "boolean",
					fieldName: "is_active",
					required: false,
					defaultValue: true,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},

				eventShape: {
					type: "string",
					fieldName: "event_shape",
					required: true,
					defaultValue: "snapshot",
					validator: {
						input: z.enum(["snapshot", "thin"]).optional(),
						output: z.enum(["snapshot", "thin"]),
					},
				},

				apiVersion: {
					type: "string",
					fieldName: "api_version",
					required: true,
					sortable: true,
					validator: {
						input: z.string().max(20),
						output: z.string(),
					},
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				deleted: {
					type: "boolean",
					fieldName: "deleted",
					required: true,
					defaultValue: false,
					input: false,
					returned: true,
					validator: { output: z.boolean() },
					index: true,
				},

				deletedAt: {
					type: "date",
					fieldName: "deleted_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "webhook_endpoint_active_idx",
						fields: ["isActive", "deleted"],
					},
					{
						name: "webhook_endpoint_url_idx",
						unique: true,
						fields: ["url"],
					},
				],
			},

			relations: {
				webhookDeliveries: {
					kind: "many",
					model: "webhook_delivery",
					foreignKey: "endpointId",
				},
			},
		},

		webHookDeliveries: {
			modelName: "webhook_deliveries",
			order: 2,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				endpointId: {
					type: "uuid",
					fieldName: "endpoint_id",
					required: true,
					references: {
						model: "webhook_endpoints",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				eventId: {
					type: "uuid",
					fieldName: "event_id",
					required: true,
					references: {
						model: "event",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				url: {
					type: "string",
					fieldName: "url",
					required: true,
					validator: { input: z.string().url().max(2048), output: z.string() },
				},

				payload: {
					type: "json",
					fieldName: "payload",
					required: true,
					validator: {
						input: z.unknown(),
						output: z.unknown(),
					},
				},

				headers: {
					type: "json",
					fieldName: "headers",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				statusCode: {
					type: "number",
					fieldName: "status_code",
					required: false,
					validator: {
						input: z.number().int().optional(),
						output: z.number().int().optional(),
					},
				},

				responseBody: {
					type: "string",
					fieldName: "response_body",
					required: false,
				},

				responseTimeMs: {
					type: "number",
					fieldName: "response_time_ms",
					required: false,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int().optional(),
					},
				},

				error: {
					type: "string",
					fieldName: "error",
					required: false,
				},

				status: {
					type: "string",
					fieldName: "status",
					required: true,
					defaultValue: WebHookStatus.PENDING,
					sortable: true,
					validator: {
						input: z.enum(WebHookStatus).optional(),
						output: z.enum(WebHookStatus),
					},
					index: true,
				},

				attempts: {
					type: "number",
					fieldName: "attempts",
					required: false,
					defaultValue: 0,
					validator: {
						input: z.number().int().min(0).optional(),
						output: z.number().int(),
					},
				},

				nextRetryAt: {
					type: "date",
					fieldName: "next_retry_at",
					required: false,
					validator: {
						input: z.date().optional(),
						output: z.date().optional(),
					},
					index: true,
				},

				deliveredAt: {
					type: "date",
					fieldName: "delivered_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				trigger: {
					type: "string",
					fieldName: "trigger",
					required: true,
					defaultValue: WebHookTrigger.SYSTEM,
					sortable: true,
					validator: {
						input: z.enum(WebHookTrigger).optional(),
						output: z.enum(WebHookTrigger),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "webhook_deliveries_endpoint_idx",
						fields: ["endpointId", "createdAt"],
					},
					{
						name: "webhook_deliveries_event_idx",
						fields: ["eventId"],
					},
					{
						name: "webhook_deliveries_status_idx",
						fields: ["status", "createdAt"],
					},
					{
						name: "webhook_deliveries_retry_idx",
						fields: ["status", "nextRetryAt"],
					},
				],
			},

			checks: [
				{
					name: "webhook_deliveries_attempts_gte_0",
					kind: "gte",
					field: "attempts",
					value: 0,
				},
			],

			relations: {
				endpoint: {
					kind: "one",
					model: "webhook_endpoints",
					foreignKey: "endpointId",
				},
				event: { kind: "one", model: "event", foreignKey: "eventId" },
			},
		},

		checkoutSessions: {
			modelName: "checkout_sessions",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				customerId: {
					type: "uuid",
					fieldName: "customer_id",
					required: true,
					references: {
						model: "customer",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				customerEmail: {
					type: "string",
					fieldName: "customer_email",
					required: true,
					sortable: true,
					validator: {
						input: z.email().max(255),
						output: z.string(),
					},
				},

				agentOrderId: {
					type: "uuid",
					fieldName: "agent_order_id",
					required: false,
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
				},

				mode: {
					type: "string",
					fieldName: "mode",
					required: true,
					defaultValue: CheckoutSessionMode.PAYMENT,
					sortable: true,
					validator: {
						input: z.enum(CheckoutSessionMode).optional(),
						output: z.enum(CheckoutSessionMode),
					},
				},

				status: {
					type: "string",
					fieldName: "status",
					required: true,
					defaultValue: CheckoutSessionStatus.OPEN,
					sortable: true,
					validator: {
						input: z.enum(CheckoutSessionStatus).optional(),
						output: z.enum(CheckoutSessionStatus),
					},
					index: true,
				},

				successUrl: {
					type: "string",
					fieldName: "success_url",
					required: false,
					validator: {
						input: z.url().max(2048).optional(),
						output: z.string().optional(),
					},
				},

				cancelUrl: {
					type: "string",
					fieldName: "cancel_url",
					required: false,
					validator: {
						input: z.url().max(2048).optional(),
						output: z.string().optional(),
					},
				},

				paymentIntentId: {
					type: "uuid",
					fieldName: "payment_intent_id",
					required: false,
					references: {
						model: "payment_intent",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				subscriptionId: {
					type: "uuid",
					fieldName: "subscription_id",
					required: false,
					references: {
						model: "subscription",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				expiresAt: {
					type: "date",
					fieldName: "expires_at",
					required: true,
					validator: { input: z.date(), output: z.date() },
					index: true,
				},

				completedAt: {
					type: "date",
					fieldName: "completed_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
					index: true,
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{ name: "checkout_session_customer_idx", fields: ["customerId"] },
					{ name: "checkout_session_status_idx", fields: ["status"] },
					{
						name: "checkout_session_expires_at_idx",
						fields: ["expiresAt", "status"],
					},
				],
			},

			relations: {
				events: { kind: "many", model: "sessions", foreignKey: "sessionId" },
				lineItems: {
					kind: "many",
					model: "checkout_session_line_items",
					foreignKey: "sessionId",
				},
				customer: { kind: "one", model: "customer", foreignKey: "customerId" },
				paymentIntent: {
					kind: "one",
					model: "payment_intent",
					foreignKey: "paymentIntentId",
				},
				subscription: {
					kind: "one",
					model: "subscription",
					foreignKey: "subscriptionId",
				},
			},
		},

		checkoutSessionLineItems: {
			modelName: "checkout_session_line_items",
			order: 2,
			fields: {
				id: {
					type: "number",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
				},

				sessionId: {
					type: "uuid",
					fieldName: "session_id",
					required: true,
					references: {
						model: "checkout_sessions",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				priceId: {
					type: "uuid",
					fieldName: "price_id",
					required: true,
					references: {
						model: "prices",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				quantity: {
					type: "number",
					fieldName: "quantity",
					required: false,
					defaultValue: 1,
					validator: {
						input: z.number().int().min(1).optional(),
						output: z.number().int(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "checkout_session_line_item_session_idx",
						fields: ["sessionId"],
					},
					{
						name: "checkout_session_line_item_price_idx",
						fields: ["priceId"],
					},
				],
			},

			checks: [
				{
					name: "checkout_session_line_item_quantity_gt_0",
					kind: "gt",
					field: "quantity",
					value: 0,
				},
			],

			relations: {
				session: {
					kind: "one",
					model: "checkout_sessions",
					foreignKey: "sessionId",
				},
				price: {
					kind: "one",
					model: "prices",
					foreignKey: "priceId",
				},
			},
		},

		sessionEvents: {
			modelName: "session_events",
			order: 2,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				sessionId: {
					type: "uuid",
					fieldName: "session_id",
					required: true,
					references: {
						model: "checkout_sessions",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				eventId: {
					type: "uuid",
					fieldName: "event_id",
					required: true,
					references: {
						model: "event",
						field: "id",
						onDelete: "cascade",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				unique: [
					{
						name: "session_event_session_event_idx",
						fields: ["sessionId", "eventId"],
					},
				],
				indexes: [
					{ name: "session_event_session_idx", fields: ["sessionId"] },
					{ name: "session_event_event_idx", fields: ["eventId"] },
				],
			},

			relations: {
				session: {
					kind: "one",
					model: "checkout_sessions",
					foreignKey: "sessionId",
				},
				event: { kind: "one", model: "event", foreignKey: "eventId" },
			},
		},

		paymentIntents: {
			modelName: "payment_intents",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				customerId: {
					type: "uuid",
					fieldName: "customer_id",
					required: true,
					references: {
						model: "customer",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				amount: {
					type: "number",
					fieldName: "amount",
					required: true,
					validator: {
						input: z.number().int().min(1),
						output: z.number().int(),
					},
				},

				status: {
					type: "string",
					fieldName: "status",
					required: true,
					defaultValue: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					sortable: true,
					validator: {
						input: z.enum(PaymentIntentStatus).optional(),
						output: z.enum(PaymentIntentStatus),
					},
					index: true,
				},

				subscriptionId: {
					type: "uuid",
					fieldName: "subscription_id",
					required: false,
					references: {
						model: "subscription",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				invoiceId: {
					type: "uuid",
					fieldName: "invoice_id",
					required: false,
					references: {
						model: "invoice",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				idempotencyKey: {
					type: "string",
					fieldName: "idempotency_key",
					required: false,
					unique: true,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
					index: true,
				},

				description: {
					type: "string",
					fieldName: "description",
					required: false,
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				completedAt: {
					type: "date",
					fieldName: "completed_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				canceledAt: {
					type: "date",
					fieldName: "canceled_at",
					required: false,
					input: false,
					returned: true,
					validator: { output: z.date().optional() },
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
					index: true,
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{ name: "payment_intent_customer_idx", fields: ["customerId"] },
					{
						name: "payment_intent_status_idx",
						fields: ["status", "createdAt"],
					},
					{ name: "payment_intent_invoice_idx", fields: ["invoiceId"] },
					{
						name: "payment_intent_subscription_idx",
						fields: ["subscriptionId"],
					},
					{
						name: "payment_intent_customer_status_idx",
						fields: ["customerId", "status"],
					},
				],
			},

			checks: [
				{
					name: "payment_intent_amount_gt_0",
					kind: "gt",
					field: "amount",
					value: 0,
				},
			],

			relations: {
				customer: { kind: "one", model: "customer", foreignKey: "customerId" },
				subscription: {
					kind: "one",
					model: "subscription",
					foreignKey: "subscriptionId",
				},
				invoice: { kind: "one", model: "invoice", foreignKey: "invoiceId" },
				transactions: {
					kind: "many",
					model: "transactions",
					foreignKey: "paymentIntentId",
				},
			},
		},

		transactions: {
			modelName: "transactions",
			order: 2,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				customerId: {
					type: "uuid",
					fieldName: "customer_id",
					required: true,
					references: {
						model: "customer",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				paymentIntentId: {
					type: "uuid",
					fieldName: "payment_intent_id",
					required: true,
					references: {
						model: "payment_intent",
						field: "id",
						onDelete: "restrict",
					},
					validator: { input: z.uuid(), output: z.uuid() },
					index: true,
				},

				amount: {
					type: "number",
					fieldName: "amount",
					required: true,
					validator: {
						input: z.number().int().min(1),
						output: z.number().int(),
					},
				},

				type: {
					type: "string",
					fieldName: "type",
					required: true,
					defaultValue: Transaction.PAYMENT,
					sortable: true,
					validator: {
						input: z.enum(Transaction).optional(),
						output: z.enum(Transaction),
					},
					index: true,
				},

				status: {
					type: "string",
					fieldName: "status",
					required: true,
					defaultValue: TransactionStatus.PENDING,
					sortable: true,
					validator: {
						input: z.enum(TransactionStatus).optional(),
						output: z.enum(TransactionStatus),
					},
					index: true,
				},

				provider: {
					type: "string",
					fieldName: "provider",
					required: true,
					sortable: true,
				},

				providerReference: {
					type: "string",
					fieldName: "provider_reference",
					required: true,
					unique: true,
					sortable: true,
					validator: {
						input: z.string().max(255),
						output: z.string(),
					},
					index: true,
				},

				providerMetadata: {
					type: "json",
					fieldName: "provider_metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				lastError: {
					type: "json",
					fieldName: "last_error",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				description: {
					type: "string",
					fieldName: "description",
					required: false,
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
					index: true,
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "transactions_customer_idx",
						fields: ["customerId", "createdAt"],
					},
					{
						name: "transactions_payment_intent_idx",
						fields: ["paymentIntentId"],
					},
					{
						name: "transactions_status_idx",
						fields: ["status", "createdAt"],
					},
					{
						name: "transactions_provider_reference_idx",
						unique: true,
						fields: ["providerReference"],
					},
					{
						name: "transactions_customer_type_status_idx",
						fields: ["customerId", "type", "status"],
					},
				],
			},

			checks: [
				{
					name: "transactions_amount_gt_0",
					kind: "gt",
					field: "amount",
					value: 0,
				},
			],

			relations: {
				customer: { kind: "one", model: "customer", foreignKey: "customerId" },
				paymentIntent: {
					kind: "one",
					model: "payment_intent",
					foreignKey: "paymentIntentId",
				},
			},
		},

		paymentReceipts: {
			modelName: "payment_receipts",
			order: 2,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				provider: {
					type: "string",
					fieldName: "provider",
					required: true,
					sortable: true,
				},

				providerTransactionId: {
					type: "string",
					fieldName: "provider_transaction_id",
					required: true,
					unique: true,
					sortable: true,
					validator: {
						input: z.string().max(255),
						output: z.string(),
					},
					index: true,
				},

				paymentReference: {
					type: "string",
					fieldName: "payment_reference",
					required: true,
					sortable: true,
					validator: {
						input: z.string().max(255),
						output: z.string(),
					},
					index: true,
				},

				amount: {
					type: "number",
					fieldName: "amount",
					required: true,
					validator: {
						input: z.number().int().min(1),
						output: z.number().int(),
					},
				},

				settledAmount: {
					type: "number",
					fieldName: "settled_amount",
					required: false,
					validator: {
						input: z.number().int().min(1).nullable().optional(),
						output: z.number().int().nullable().optional(),
					},
				},

				settledCurrency: {
					type: "string",
					fieldName: "settled_currency",
					required: false,
					validator: {
						input: z.string().length(3).nullable().optional(),
						output: z.string().length(3).nullable().optional(),
					},
				},

				providerTransactionTime: {
					type: "string",
					fieldName: "provider_transaction_time",
					required: true,
					validator: {
						input: z.string().length(14),
						output: z.string(),
					},
				},

				providerRecordedAt: {
					type: "date",
					fieldName: "provider_recorded_at",
					required: true,
					validator: { input: z.date(), output: z.date() },
				},

				receiverAccountId: {
					type: "string",
					fieldName: "receiver_account_id",
					required: true,
					validator: {
						input: z.string().max(50),
						output: z.string(),
					},
				},

				receiverReference: {
					type: "string",
					fieldName: "receiver_reference",
					required: false,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},

				accountBalanceSnapshot: {
					type: "string",
					fieldName: "account_balance_snapshot",
					required: false,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},

				externalReference: {
					type: "string",
					fieldName: "external_reference",
					required: false,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},

				payerPhoneNumber: {
					type: "string",
					fieldName: "payer_phone_number",
					required: true,
					validator: {
						input: z.string().max(255),
						output: z.string(),
					},
				},

				normalizedPayerPhoneNumber: {
					type: "string",
					fieldName: "normalized_payer_phone_number",
					required: false,
					validator: {
						input: z.string().max(20).optional(),
						output: z.string().optional(),
					},
				},

				payerIsMasked: {
					type: "boolean",
					fieldName: "payer_is_masked",
					required: true,
					defaultValue: false,
					validator: {
						input: z.boolean().optional(),
						output: z.boolean(),
					},
				},

				payerFirstName: {
					type: "string",
					fieldName: "payer_first_name",
					required: false,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},

				payerMiddleName: {
					type: "string",
					fieldName: "payer_middle_name",
					required: false,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},

				payerLastName: {
					type: "string",
					fieldName: "payer_last_name",
					required: false,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},

				matchedInvoiceId: {
					type: "uuid",
					fieldName: "matched_invoice_id",
					required: false,
					references: {
						model: "invoice",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				paymentIntentId: {
					type: "uuid",
					fieldName: "payment_intent_id",
					required: false,
					references: {
						model: "payment_intent",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				transactionRecordId: {
					type: "uuid",
					fieldName: "transaction_record_id",
					required: false,
					references: {
						model: "transaction",
						field: "id",
						onDelete: "set null",
					},
					validator: {
						input: z.uuid().optional(),
						output: z.uuid().optional(),
					},
					index: true,
				},

				rawPayload: {
					type: "json",
					fieldName: "raw_payload",
					required: true,
					validator: {
						input: z.unknown(),
						output: z.unknown(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
					index: true,
				},

				updatedAt: {
					type: "date",
					fieldName: "updated_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: { output: z.date() },
				},
			},

			constraints: {
				indexes: [
					{
						name: "payment_receipts_provider_transaction_idx",
						unique: true,
						fields: ["provider", "providerTransactionId"],
					},
					{
						name: "payment_receipts_payment_reference_idx",
						fields: ["paymentReference"],
					},
					{
						name: "payment_receipts_invoice_idx",
						fields: ["matchedInvoiceId"],
					},
					{
						name: "payment_receipts_payment_intent_idx",
						fields: ["paymentIntentId"],
					},
					{
						name: "payment_receipts_transaction_record_idx",
						fields: ["transactionRecordId"],
					},
				],
			},

			checks: [
				{
					name: "payment_receipts_amount_gt_0",
					kind: "gt",
					field: "amount",
					value: 0,
				},
			],

			relations: {
				matchedInvoice: {
					kind: "one",
					model: "invoice",
					foreignKey: "matchedInvoiceId",
				},
				paymentIntent: {
					kind: "one",
					model: "payment_intent",
					foreignKey: "paymentIntentId",
				},
				transactionRecord: {
					kind: "one",
					model: "transaction",
					foreignKey: "transactionRecordId",
				},
			},
		},

		auditLogs: {
			modelName: "audit_logs",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					fieldName: "id",
					required: true,
					input: false,
					returned: true,
					unique: true,
					validator: { output: z.uuid() },
				},

				action: {
					type: "string",
					fieldName: "action",
					required: true,
					sortable: true,
					validator: {
						input: z.enum(AuditAction),
						output: z.enum(AuditAction),
					},
					index: true,
				},

				actorType: {
					type: "string",
					fieldName: "actor_type",
					required: true,
					sortable: true,
					validator: {
						input: z.enum(AuditActor),
						output: z.enum(AuditActor),
					},
					index: true,
				},

				actorId: {
					type: "string",
					fieldName: "actor_id",
					required: false,
					sortable: true,
					validator: {
						input: z.string().max(255).optional(),
						output: z.string().optional(),
					},
				},

				objectType: {
					type: "string",
					fieldName: "object_type",
					required: true,
					sortable: true,
					validator: {
						input: z.string().max(50),
						output: z.string(),
					},
					index: true,
				},

				objectId: {
					type: "string",
					fieldName: "object_id",
					required: true,
					sortable: true,
					validator: {
						input: z.string().max(255),
						output: z.string(),
					},
					index: true,
				},

				changes: {
					type: "json",
					fieldName: "changes",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				ipAddress: {
					type: "string",
					fieldName: "ip_address",
					required: false,
					validator: {
						input: z.string().max(45).optional(),
						output: z.string().optional(),
					},
				},

				userAgent: {
					type: "string",
					fieldName: "user_agent",
					required: false,
					validator: {
						input: z.string().optional(),
						output: z.string().optional(),
					},
				},

				apiVersion: {
					type: "string",
					fieldName: "api_version",
					required: false,
					sortable: true,
					validator: {
						input: z.string().max(20).optional(),
						output: z.string().optional(),
					},
				},

				metadata: {
					type: "json",
					fieldName: "metadata",
					required: false,
					validator: {
						input: z.unknown().optional(),
						output: z.unknown().optional(),
					},
				},

				createdAt: {
					type: "date",
					fieldName: "created_at",
					required: true,
					input: false,
					returned: true,
					defaultValue: () => realClock.now(),
					validator: { output: z.date() },
					index: true,
				},
			},

			constraints: {
				indexes: [
					{
						name: "audit_log_action_idx",
						fields: ["action", "createdAt"],
					},
					{
						name: "audit_log_actor_idx",
						fields: ["actorType", "actorId"],
					},
					{
						name: "audit_log_object_idx",
						fields: ["objectType", "objectId", "createdAt"],
					},
					{
						name: "audit_log_created_at_idx",
						fields: ["createdAt"],
					},
				],
			},
		},

		vatBadDebtReliefs: {
			modelName: "vat_bad_debt_reliefs",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					required: true,
					input: false,
					returned: true,
					fieldName: "id",
					unique: true,
					validator: { output: z.uuid() },
				},
				invoiceId: {
					type: "uuid",
					required: true,
					fieldName: "invoice_id",
					references: { model: "invoices", field: "id", onDelete: "restrict" },
					validator: { input: z.uuid(), output: z.uuid() },
				},
				currency: {
					type: "string",
					required: true,
					fieldName: "currency",
					validator: { input: z.string().length(3), output: z.string() },
				},
				amount: {
					type: "number",
					required: true,
					bigint: true,
					fieldName: "amount",
					validator: { input: z.number().int().positive(), output: z.number() },
				},
				actor: {
					type: "string",
					required: true,
					fieldName: "actor",
					validator: { input: z.string().min(1).max(255), output: z.string() },
				},
				note: {
					type: "string",
					required: true,
					fieldName: "note",
					validator: { input: z.string().min(1), output: z.string() },
				},
				idempotencyKey: {
					type: "string",
					required: true,
					fieldName: "idempotency_key",
					unique: true,
					validator: { input: z.string().min(1).max(255), output: z.string() },
				},
				recordedAt: {
					type: "date",
					required: true,
					fieldName: "recorded_at",
					validator: { input: z.date(), output: z.date() },
				},
				createdAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "created_at",
					defaultValue: () => realClock.now(),
					validator: dateOutputValidator,
				},
			},
			constraints: {
				indexes: [
					{
						name: "vat_bad_debt_reliefs_invoice_idx",
						fields: ["invoiceId"],
					},
					{
						name: "vat_bad_debt_reliefs_idempotency_key_idx",
						unique: true,
						fields: ["idempotencyKey"],
					},
				],
			},
		},

		refundParties: {
			modelName: "refund_parties",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					required: true,
					input: false,
					returned: true,
					fieldName: "id",
					unique: true,
					validator: { output: z.uuid() },
				},
				refundId: {
					type: "uuid",
					required: true,
					fieldName: "refund_id",
					references: { model: "refunds", field: "id", onDelete: "restrict" },
					validator: { input: z.uuid(), output: z.uuid() },
				},
				role: {
					type: "string",
					required: true,
					fieldName: "role",
					validator: { input: z.string().min(1).max(32), output: z.string() },
				},
				payerType: {
					type: "string",
					required: true,
					fieldName: "payer_type",
					validator: { input: z.string().min(1).max(32), output: z.string() },
				},
				payerIdentifier: {
					type: "string",
					required: true,
					fieldName: "payer_identifier",
					validator: { input: z.string().min(1).max(255), output: z.string() },
				},
				payerHash: {
					type: "string",
					required: false,
					fieldName: "payer_hash",
					validator: {
						input: z.string().max(64).nullable().optional(),
						output: z.string().nullable(),
					},
				},
				createdAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "created_at",
					defaultValue: () => realClock.now(),
					validator: dateOutputValidator,
				},
			},
			constraints: {
				indexes: [
					{
						name: "refund_parties_refund_idx",
						fields: ["refundId"],
					},
					{
						name: "refund_parties_refund_role_idx",
						unique: true,
						fields: ["refundId", "role"],
					},
					{
						name: "refund_parties_payer_type_idx",
						fields: ["payerType", "createdAt"],
					},
				],
			},
		},

		operatorApprovals: {
			modelName: "operator_approvals",
			order: 1,
			fields: {
				id: {
					type: "uuid",
					required: true,
					input: false,
					returned: true,
					fieldName: "id",
					unique: true,
					validator: { output: z.uuid() },
				},
				action: {
					type: "string",
					required: true,
					fieldName: "action",
					validator: { input: z.string().min(1).max(64), output: z.string() },
				},
				objectType: {
					type: "string",
					required: true,
					fieldName: "object_type",
					validator: { input: z.string().min(1).max(64), output: z.string() },
				},
				objectId: {
					type: "string",
					required: true,
					fieldName: "object_id",
					validator: { input: z.string().min(1).max(128), output: z.string() },
				},
				reasons: {
					type: "json",
					required: true,
					fieldName: "reasons",
					validator: { input: z.unknown(), output: z.unknown() },
				},
				payload: {
					type: "json",
					required: true,
					fieldName: "payload",
					validator: { input: z.unknown(), output: z.unknown() },
				},
				amount: {
					type: "number",
					required: false,
					fieldName: "amount",
					validator: {
						input: z.number().int().nullable().optional(),
						output: z.number().int().nullable(),
					},
				},
				currency: {
					type: "string",
					required: false,
					fieldName: "currency",
					validator: {
						input: z.string().length(3).nullable().optional(),
						output: z.string().nullable(),
					},
				},
				status: {
					type: "string",
					required: true,
					fieldName: "status",
					defaultValue: "pending",
					validator: {
						input: z.enum(["pending", "approved", "canceled"]).optional(),
						output: z.enum(["pending", "approved", "canceled"]),
					},
				},
				approvalKind: {
					type: "string",
					required: false,
					fieldName: "approval_kind",
					validator: {
						input: z.enum(["second_actor", "timed_self"]).nullable().optional(),
						output: z.enum(["second_actor", "timed_self"]).nullable(),
					},
				},
				requestedBy: {
					type: "string",
					required: true,
					fieldName: "requested_by",
					validator: { input: z.string().min(3).max(64), output: z.string() },
				},
				requestedAt: {
					type: "date",
					required: true,
					fieldName: "requested_at",
					defaultValue: () => realClock.now(),
					validator: dateOutputValidator,
				},
				selfApproveAfter: {
					type: "date",
					required: true,
					fieldName: "self_approve_after",
					validator: { input: z.date(), output: z.date() },
				},
				decidedBy: {
					type: "string",
					required: false,
					fieldName: "decided_by",
					validator: {
						input: z.string().min(3).max(64).nullable().optional(),
						output: z.string().nullable(),
					},
				},
				decidedAt: {
					type: "date",
					required: false,
					fieldName: "decided_at",
					validator: {
						input: z.date().nullable().optional(),
						output: z.date().nullable(),
					},
				},
				result: {
					type: "json",
					required: false,
					fieldName: "result",
					validator: {
						input: z.unknown().nullable().optional(),
						output: z.unknown().nullable(),
					},
				},
				createdAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "created_at",
					defaultValue: () => realClock.now(),
					validator: dateOutputValidator,
				},
				updatedAt: {
					type: "date",
					required: true,
					input: false,
					returned: true,
					fieldName: "updated_at",
					defaultValue: () => realClock.now(),
					onUpdate: () => realClock.now(),
					validator: dateOutputValidator,
				},
			},
			constraints: {
				indexes: [
					{
						name: "operator_approvals_status_requested_at_idx",
						fields: ["status", "requestedAt"],
					},
					{
						name: "operator_approvals_object_idx",
						fields: ["objectType", "objectId", "status"],
					},
				],
			},
		},
	} satisfies SenlyDBSchema;
};

export const getTables = (): SenlyDBSchema =>
	mergeCanonicalTableMetadata(getLegacyTables());
