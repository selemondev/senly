import { addPrefix, toUnix } from "@/core/db/utils";
import type {
	BenefitFileResponse,
	BenefitFulfillmentResponse,
	BenefitGrantResponse,
	BenefitOauthLinkResponse,
	BenefitResponse,
	LicenseKeyActivationResponse,
	LicenseKeyResponse,
} from "@/core/schemas";
import type {
	DbBenefit,
	DbBenefitFile,
	DbBenefitFulfillment,
	DbBenefitGrant,
	DbBenefitOauthLink,
	DbLicenseKey,
	DbLicenseKeyActivation,
} from "@/core/types/db/schema/db";
import { type Metadata } from "@/core/utils/metadata";

export const benefitResponse = (result: DbBenefit): BenefitResponse => ({
	id: addPrefix("benefits", result.id),
	object: "benefit" as const,
	type: result.type,
	name: result.name,
	slug: result.slug,
	description: result.description,
	// SAFETY: benefits.properties is validated by benefit schemas before persistence.
	properties: (result.properties ?? {}) as BenefitResponse["properties"],
	active: result.active,
	// SAFETY: benefits.metadata is validated by metadataSchema before write.
	metadata: (result.metadata ?? null) as Metadata | null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const benefitGrantResponse = (
	result: DbBenefitGrant,
): BenefitGrantResponse => ({
	id: addPrefix("benefit_grants", result.id),
	object: "benefit_grant" as const,
	benefit_id: addPrefix("benefits", result.benefit_id),
	customer_id: addPrefix("customers", result.customer_id),
	subscription_id: result.subscription_id
		? addPrefix("subscriptions", result.subscription_id)
		: null,
	payment_intent_id: result.payment_intent_id
		? addPrefix("payment_intents", result.payment_intent_id)
		: null,
	subscription_seat_id: result.subscription_seat_id
		? addPrefix("subscription_seats", result.subscription_seat_id)
		: null,
	status: result.status,
	granted_at: toUnix(result.granted_at),
	revoked_at: toUnix(result.revoked_at),
	expires_at: toUnix(result.expires_at),
	// SAFETY: benefit_grants.properties is written only as a JSON object by grant writers.
	properties: (result.properties ?? {}) as BenefitGrantResponse["properties"],
	error: result.error,
	// SAFETY: benefit_grants.metadata is validated by metadataSchema before write.
	metadata: (result.metadata ?? null) as Metadata | null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const benefitFulfillmentResponse = (
	result: DbBenefitFulfillment,
): BenefitFulfillmentResponse => ({
	id: addPrefix("benefit_fulfillments", result.id),
	object: "benefit_fulfillment" as const,
	benefit_grant_id: addPrefix("benefit_grants", result.benefit_grant_id),
	provider: result.provider,
	status: result.status,
	external_ref: result.external_ref,
	attempts: result.attempts,
	last_error: result.last_error,
	delivered_at: toUnix(result.delivered_at),
	// SAFETY: benefit_fulfillments.metadata is validated by metadataSchema before write.
	metadata: (result.metadata ?? null) as Metadata | null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const benefitFileResponse = (
	result: DbBenefitFile,
): BenefitFileResponse => ({
	id: addPrefix("benefit_files", result.id),
	object: "benefit_file" as const,
	benefit_id: addPrefix("benefits", result.benefit_id),
	filename: result.filename,
	size: result.size,
	content_type: result.content_type,
	checksum: result.checksum,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const benefitOauthLinkResponse = (
	result: DbBenefitOauthLink,
): BenefitOauthLinkResponse => ({
	id: addPrefix("benefit_oauth_links", result.id),
	object: "benefit_oauth_link" as const,
	customer_id: addPrefix("customers", result.customer_id),
	provider: result.provider,
	external_id: result.external_id,
	external_username: result.external_username,
	access_token: result.access_token,
	refresh_token: result.refresh_token,
	scopes: result.scopes,
	expires_at: toUnix(result.expires_at),
	// SAFETY: benefit_oauth_links.metadata is validated by metadataSchema before write.
	metadata: (result.metadata ?? null) as Metadata | null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const licenseKeyResponse = (
	result: DbLicenseKey,
	key: string,
): LicenseKeyResponse => ({
	id: addPrefix("license_keys", result.id),
	object: "license_key" as const,
	benefit_grant_id: addPrefix("benefit_grants", result.benefit_grant_id),
	customer_id: addPrefix("customers", result.customer_id),
	key,
	display_key: result.display_key,
	status: result.status,
	limit_activations: result.limit_activations,
	usage: result.usage,
	limit_usage: result.limit_usage,
	validations: result.validations,
	last_validated_at: toUnix(result.last_validated_at),
	expires_at: toUnix(result.expires_at),
	// SAFETY: license_keys.metadata is validated by metadataSchema before write.
	metadata: (result.metadata ?? null) as Metadata | null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

export const licenseKeyActivationResponse = (
	result: DbLicenseKeyActivation,
): LicenseKeyActivationResponse => ({
	id: addPrefix("license_key_activations", result.id),
	object: "license_key_activation" as const,
	license_key_id: addPrefix("license_keys", result.license_key_id),
	label: result.label,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});
