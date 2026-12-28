set standard_conforming_strings = on;

set timezone = 'UTC';

set datestyle = 'ISO, YMD';

create type "customer_balance_transaction_type" as enum ('PRORATION_CREDIT', 'PAYMENT_RECEIPT', 'INVOICE_APPLIED', 'INVOICE_VOID_RETURNED', 'REFUND', 'REFUND_RETURNED', 'REFUND_RECLAIMED', 'ADJUSTMENT', 'CREDIT_NOTE', 'CREDIT_NOTE_VOID', 'PAYOUT', 'PAYOUT_RETURNED', 'PAYOUT_RECLAIMED');

create type "agent_identity_status" as enum ('ACTIVE', 'REVOKED');

create type "product_type" as enum ('good', 'service');

create type "price_type" as enum ('ONE_TIME', 'RECURRING', 'METERED');

create type "model_type" as enum ('FLAT', 'PER_UNIT', 'TIERED', 'VOLUME', 'PACKAGE');

create type "billing_interval_type" as enum ('DAY', 'WEEK', 'MONTH', 'YEAR');

create type "usage_aggregation_type" as enum ('COUNT', 'SUM', 'MAX', 'LAST_DURING_PERIOD', 'LAST_EVER', 'UNIQUE_COUNT', 'MIN', 'AVG');

create type "tax_behavior_type" as enum ('exclusive', 'inclusive');

create type "discount_type" as enum ('PERCENTAGE', 'FIXED_AMOUNT');

create type "discount_duration" as enum ('ONCE', 'FOREVER', 'REPEATING');

create type "subscription_status_type" as enum ('INCOMPLETE', 'INCOMPLETE_EXPIRED', 'TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED', 'UNPAID', 'PAUSED');

create type "collection_method_type" as enum ('SEND_INVOICE');

create type "trial_missing_payment_method_type" as enum ('CANCEL', 'CREATE_INVOICE');

create type "invoice_status" as enum ('DRAFT', 'OPEN', 'PAID', 'VOID', 'UNCOLLECTIBLE');

create type "invoice_partial_payments" as enum ('allowed', 'disallowed');

create type "invoice_billing_reason" as enum ('THRESHOLD');

create type "webhook_event_shape" as enum ('snapshot', 'thin');

create type "webhook_endpoint_disabled_reason" as enum ('manual', 'gone', 'failing');

create type "webhook_event_status" as enum ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'RETRYING');

create type "webhook_trigger" as enum ('SYSTEM', 'MANUAL', 'RETRY');

create type "checkout_session" as enum ('PAYMENT', 'SUBSCRIPTION');

create type "checkout_session_status" as enum ('OPEN', 'COMPLETE', 'EXPIRED');

create type "payment_intent_status" as enum ('REQUIRES_CONFIRMATION', 'PROCESSING', 'REQUIRES_ACTION', 'SUCCEEDED', 'FAILED', 'CANCELED');

create type "transaction_type" as enum ('PAYMENT');

create type "transaction_status" as enum ('PENDING', 'COMPLETED', 'FAILED', 'REVERSED');

create type "payment_receipt_status" as enum ('DETECTED', 'FINAL', 'HELD', 'SETTLED', 'NEEDS_REVIEW', 'UNMATCHED', 'IGNORED', 'DROPPED');

create type "agent_quote_status" as enum ('OPEN', 'ACCEPTED', 'EXPIRED', 'CANCELED');

create type "agent_order_status" as enum ('REQUIRES_APPROVAL', 'APPROVED', 'CHECKOUT_CREATED', 'COMPLETED', 'CANCELED', 'EXPIRED', 'REJECTED');

create type "audit_action" as enum ('CREATE', 'UPDATE', 'DELETE', 'CANCEL');

create type "audit_actor" as enum ('PROVIDER', 'SYSTEM', 'API', 'CUSTOMER', 'OPERATOR');

create type "subscription_schedule_status" as enum ('PENDING', 'COMPLETED', 'CANCELED', 'FAILED');

create type "refund_reason" as enum ('REQUESTED_BY_CUSTOMER', 'DUPLICATE', 'FRAUDULENT', 'OTHER', 'EXTERNAL_REVERSAL', 'RESOLUTION_CORRECTION', 'TRANSFER_MISSING');

create type "refund_status" as enum ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELED');

create type "provider_request_status" as enum ('not_sent', 'sent', 'outcome_unknown', 'answered', 'exhausted');

create type "refund_transfer_status" as enum ('awaiting_approval', 'awaiting_transfer', 'checking', 'verified', 'rejected', 'missing');

create type "payout_status" as enum ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELED');

create type "ledger_account" as enum ('PROVIDER_CLEARING', 'CUSTOMER_RECEIVABLE', 'REVENUE', 'DEFERRED_REVENUE', 'REFUNDS_PAYABLE', 'CREDITS_LIABILITY', 'VAT_PAYABLE', 'CUSTOMER_BALANCE', 'PROVIDER_PAYOUT_FLOAT', 'PAYOUTS_PAYABLE', 'PROVIDER_FEES', 'ROUNDING_DIFFERENCES');

create type "ledger_direction" as enum ('DEBIT', 'CREDIT');

create type "benefit_type" as enum ('CUSTOM', 'CREDITS', 'LICENSE_KEYS', 'FEATURE_FLAG', 'FILE_DOWNLOADS', 'DISCORD', 'GITHUB_REPOSITORY', 'SLACK_CONNECT', 'LIMIT');

create type "benefit_grant_status" as enum ('PENDING', 'GRANTED', 'REVOKED', 'FAILED');

create type "license_key_status" as enum ('GRANTED', 'REVOKED', 'DISABLED');

create type "seat_status" as enum ('ASSIGNED', 'REVOKED');

create type "benefit_fulfillment_provider" as enum ('DISCORD', 'GITHUB_REPOSITORY', 'SLACK_CONNECT');

create type "benefit_fulfillment_status" as enum ('PENDING', 'DELIVERED', 'FAILED', 'REVOCATION_REQUIRED');

create type "benefit_oauth_provider" as enum ('DISCORD', 'GITHUB_REPOSITORY');

create type "test_clock_status" as enum ('READY', 'ADVANCING', 'FAILED');

create type "provider_callback_outcome" as enum ('received', 'processed', 'duplicate', 'unmatched', 'refused', 'dropped', 'failed', 'interim_result');

create type "portal_session_kind" as enum ('billing', 'benefits');

create type "credit_note_status" as enum ('ISSUED', 'VOID');

create type "credit_note_outcome" as enum ('REDUCE_AMOUNT_DUE', 'REFUND', 'CUSTOMER_BALANCE');

create type "credit_note_reason" as enum ('DUPLICATE', 'FRAUDULENT', 'ORDER_CHANGE', 'PRODUCT_UNSATISFACTORY', 'OTHER');

create type "limit_usage_operation" as enum ('add', 'set');

create type "plugin_hook_delivery_status" as enum ('pending', 'failed');

create type "payment_attempt_flow" as enum ('PUSH_PROMPT', 'PAYER_TRANSFER', 'UNSOLICITED', 'HOSTED', 'POPUP');

create type "payment_attempt_status" as enum ('STARTED', 'PENDING', 'OUTCOME_UNKNOWN', 'SUCCEEDED', 'SUCCEEDED_LATE', 'FAILED', 'SUPERSEDED');

create type "payment_instance_mode" as enum ('live', 'test');

create type "provider_watch_cursor_status" as enum ('ACTIVE', 'PAUSED', 'FAILING');

create type "reporting_object_type" as enum ('invoice', 'credit_note', 'payment_intent', 'refund', 'payout');

create type "operator_approval_status" as enum ('pending', 'approved', 'canceled');

create type "operator_approval_kind" as enum ('second_actor', 'timed_self');

create type "x402_payment_status" as enum ('VERIFIED', 'CLAIMED', 'SETTLING', 'DELIVERED', 'UNCONFIRMED', 'UNDELIVERED', 'VOIDED', 'DELIVERY_LOST');

create table "customers" (
  "id" uuid not null primary key,
  "payment_method_id" text collate pg_catalog.ucs_basic,
  "phone_number" varchar(20) collate pg_catalog.ucs_basic,
  "first_name" varchar(255) collate pg_catalog.ucs_basic not null,
  "last_name" text collate pg_catalog.ucs_basic,
  "email" varchar(255) collate pg_catalog.ucs_basic not null,
  "metadata" jsonb,
  "external_id" varchar(255) collate pg_catalog.ucs_basic,
  "deleted" boolean not null default false,
  "deleted_at" timestamp(6) with time zone,
  "test_clock_id" uuid,
  "state_version" integer not null default 0,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  "time_zone" varchar(64) collate pg_catalog.ucs_basic,
  "account_reference" varchar(20) collate pg_catalog.ucs_basic,
  constraint "senly_domain_4327a31b" check ("deleted_at" is null or (isfinite("deleted_at") and "deleted_at" >= '1000-01-01 00:00:00.000000+00' and "deleted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_6ed987a8" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_556116d1" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "customer_first_name_idx" on "customers" ("first_name");

create index "customer_email_idx" on "customers" ("email");

create index "customers_test_clock_idx" on "customers" ("test_clock_id");

create unique index "customer_phone_number_idx" on "customers" ("phone_number") where ("phone_number" is not null) AND ("deleted" = false);

create unique index "customer_account_reference_idx" on "customers" ("account_reference") where "account_reference" is not null;

create unique index "customer_external_id_idx" on "customers" ("external_id") where ("external_id" is not null) AND ("deleted" = false);

create table "customer_balances" (
  "customer_id" uuid not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "balance" bigint not null default 0,
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  primary key ("customer_id", "currency"),
  constraint "customer_balances_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "customer_balances_balance_check" check ("balance" >= 0),
  constraint "senly_domain_bc80933e" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create table "customer_balance_transactions" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "amount" bigint not null,
  "ending_balance" bigint not null,
  "type" "customer_balance_transaction_type" not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "description" text collate pg_catalog.ucs_basic,
  "metadata" jsonb,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic,
  "invoice_id" uuid,
  "subscription_id" uuid,
  "payment_receipt_id" uuid,
  "payment_intent_id" uuid,
  "refund_id" uuid,
  "payout_id" uuid,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "customer_balance_transactions_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "customer_balance_transactions_amount_check" check ("amount" != 0),
  constraint "customer_balance_transactions_ending_balance_check" check ("ending_balance" >= 0),
  constraint "senly_domain_0b93714c" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "customer_balance_transactions_customer_idx" on "customer_balance_transactions" ("customer_id", "created_at", "id");

create index "cbt_invoice_idx" on "customer_balance_transactions" ("invoice_id");

create unique index "cbt_proration_subscription_idx" on "customer_balance_transactions" ("subscription_id") where "type" = 'PRORATION_CREDIT';

create unique index "cbt_payment_receipt_idx" on "customer_balance_transactions" ("payment_receipt_id") where "type" = 'PAYMENT_RECEIPT';

create unique index "cbt_refund_idx" on "customer_balance_transactions" ("refund_id") where "type" = 'REFUND';

create unique index "cbt_refund_returned_idx" on "customer_balance_transactions" ("refund_id") where "type" = 'REFUND_RETURNED';

create unique index "cbt_refund_reclaimed_idx" on "customer_balance_transactions" ("refund_id") where "type" = 'REFUND_RECLAIMED';

create unique index "cbt_payout_idx" on "customer_balance_transactions" ("payout_id") where "type" = 'PAYOUT';

create unique index "cbt_payout_returned_idx" on "customer_balance_transactions" ("payout_id") where "type" = 'PAYOUT_RETURNED';

create unique index "cbt_payout_reclaimed_idx" on "customer_balance_transactions" ("payout_id") where "type" = 'PAYOUT_RECLAIMED';

create unique index "cbt_idempotency_idx" on "customer_balance_transactions" ("customer_id", "idempotency_key") where "idempotency_key" is not null;

create table "agent_identities" (
  "id" uuid not null primary key,
  "name" varchar(255) collate pg_catalog.ucs_basic not null,
  "external_id" varchar(255) collate pg_catalog.ucs_basic,
  "status" "agent_identity_status" not null default 'ACTIVE',
  "metadata" jsonb not null default '{}'::jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_5f6f579d" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_bb5abbf8" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "agent_identities_status_idx" on "agent_identities" ("status", "created_at");

create unique index "agent_identities_external_id_idx" on "agent_identities" ("external_id") where "external_id" is not null;

create table "agent_authorization_policies" (
  "id" uuid not null primary key,
  "agent_identity_id" uuid not null,
  "name" varchar(255) collate pg_catalog.ucs_basic not null,
  "active" boolean not null default true,
  "allowed_providers" jsonb not null,
  "required_approvals" integer not null default 1,
  "approval_window_minutes" integer not null default 1440,
  "metadata" jsonb not null default '{}'::jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "agent_auth_policies_required_approvals_check" check ("required_approvals" > 0),
  constraint "agent_auth_policies_approval_window_check" check ("approval_window_minutes" > 0),
  constraint "senly_domain_ad6571cf" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_1a3b6012" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "agent_authorization_policies_identity_idx" on "agent_authorization_policies" ("agent_identity_id", "created_at");

create index "agent_authorization_policies_active_idx" on "agent_authorization_policies" ("active");

create table "agent_authorization_policy_limits" (
  "policy_id" uuid not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "max_amount" bigint not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  primary key ("policy_id", "currency"),
  constraint "agent_auth_policy_limits_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "agent_auth_policy_limits_max_amount_check" check ("max_amount" > 0),
  constraint "senly_domain_c81d26fe" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_3cde808f" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create table "products" (
  "id" uuid not null primary key,
  "name" varchar(255) collate pg_catalog.ucs_basic not null,
  "normalized_name" varchar(255) collate pg_catalog.ucs_basic not null,
  "description" text collate pg_catalog.ucs_basic,
  "type" "product_type",
  "images" jsonb not null default '[]'::jsonb,
  "marketing_features" jsonb,
  "package_dimensions" jsonb,
  "shippable" boolean not null default false,
  "url" text collate pg_catalog.ucs_basic,
  "active" boolean not null default true,
  "metadata" jsonb,
  "deleted" boolean not null default false,
  "default_price_id" uuid,
  "tax" integer not null default 0,
  "tax_basis_points" integer,
  "deleted_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  "dunning" jsonb,
  constraint "senly_domain_c16f191a" check ("deleted_at" is null or (isfinite("deleted_at") and "deleted_at" >= '1000-01-01 00:00:00.000000+00' and "deleted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_879e98e9" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_0959207c" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "product_name_unique_idx" on "products" ("normalized_name") where "deleted" = false;

create table "prices" (
  "id" uuid not null primary key,
  "product_id" uuid not null,
  "meter_id" uuid,
  "unit_amount" bigint not null default 0,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "type" "price_type" not null default 'ONE_TIME',
  "model" "model_type" not null default 'FLAT',
  "billing_interval" "billing_interval_type",
  "billing_interval_count" integer,
  "trial_period_days" integer,
  "usage_aggregation" "usage_aggregation_type",
  "transform_quantity_divide_by" integer,
  "transform_quantity_round" varchar(10) collate pg_catalog.ucs_basic,
  "active" boolean not null default true,
  "archived_at" timestamp(6) with time zone,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  "billing_threshold_amount_gte" bigint,
  "tax_behavior" "tax_behavior_type" not null default 'exclusive',
  constraint "prices_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "price_recurring_fields_check" check ((("type" in ('RECURRING', 'METERED')) AND ("billing_interval" is not null) AND ("billing_interval_count" is not null) AND ("billing_interval_count" > 0)) OR (("type" = 'ONE_TIME') AND ("billing_interval" is null) AND ("billing_interval_count" is null) AND ("trial_period_days" is null))),
  constraint "price_meter_check" check ((("type" = 'METERED') AND ("meter_id" is not null)) OR (("type" != 'METERED') AND ("meter_id" is null))),
  constraint "price_usage_aggregation_check" check ((("model" in ('PER_UNIT', 'TIERED', 'VOLUME')) AND ("usage_aggregation" is not null)) OR (("model" not in ('PER_UNIT', 'TIERED', 'VOLUME')) AND ("usage_aggregation" is null))),
  constraint "price_unit_amount_check" check ((("model" in ('FLAT', 'PER_UNIT', 'PACKAGE')) AND ("unit_amount" is not null) AND ("unit_amount" >= 0)) OR ("model" in ('TIERED', 'VOLUME'))),
  constraint "price_trial_period_check" check (("trial_period_days" is null) OR ("trial_period_days" >= 0)),
  constraint "price_transform_quantity_check" check (("transform_quantity_divide_by" is null) OR ("transform_quantity_divide_by" > 0)),
  constraint "price_package_size_check" check (("model" not in ('PACKAGE')) OR ("transform_quantity_divide_by" is not null)),
  constraint "senly_domain_66ecfa1f" check ("archived_at" is null or (isfinite("archived_at") and "archived_at" >= '1000-01-01 00:00:00.000000+00' and "archived_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_a7538cd7" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_0a08df7a" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "price_product_id_idx" on "prices" ("product_id");

create index "price_meter_id_idx" on "prices" ("meter_id");

create index "price_product_active_idx" on "prices" ("product_id", "active");

create unique index "prices_id_product_id_idx" on "prices" ("id", "product_id");

create table "price_tiers" (
  "id" bigserial not null primary key,
  "price_id" uuid not null,
  "up_to" integer,
  "unit_amount" bigint not null,
  "flat_amount" bigint not null default 0,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "price_tiers_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "price_tiers_up_to_check" check (("up_to" is null) OR ("up_to" > 0)),
  constraint "price_tiers_unit_amount_check" check ("unit_amount" >= 0),
  constraint "price_tiers_flat_amount_check" check ("flat_amount" >= 0),
  constraint "senly_domain_0c59d966" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "price_tiers_price_idx" on "price_tiers" ("price_id");

create unique index "price_tiers_price_up_to_idx" on "price_tiers" ("price_id", "up_to");

create unique index "price_tiers_single_infinity_idx" on "price_tiers" ("price_id") where "up_to" is null;

create table "payment_methods" (
  "id" uuid not null primary key,
  "customer_id" uuid,
  "payment_provider" varchar(50) collate pg_catalog.ucs_basic not null,
  "payer_type" varchar(32) collate pg_catalog.ucs_basic not null,
  "payer_identifier" varchar(255) collate pg_catalog.ucs_basic not null,
  "payer_hash" varchar(64) collate pg_catalog.ucs_basic,
  "is_default" boolean not null default false,
  "last_used_at" timestamp(6) with time zone,
  "metadata" jsonb,
  "deleted" boolean not null default false,
  "deleted_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_1ef3e2e2" check ("last_used_at" is null or (isfinite("last_used_at") and "last_used_at" >= '1000-01-01 00:00:00.000000+00' and "last_used_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_4e15d601" check ("deleted_at" is null or (isfinite("deleted_at") and "deleted_at" >= '1000-01-01 00:00:00.000000+00' and "deleted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_6bd2a3de" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_7d5255ef" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "payment_method_customer_active_idx" on "payment_methods" ("customer_id", "deleted");

create index "payment_method_customer_default_idx" on "payment_methods" ("customer_id", "is_default", "deleted");

create unique index "payment_method_customer_payer_idx" on "payment_methods" ("customer_id", "payer_type", "payer_identifier") where "deleted" = false;

create unique index "payment_method_single_default_idx" on "payment_methods" ("customer_id") where ("is_default" = true) AND ("deleted" = false);

create table "discounts" (
  "id" uuid not null primary key,
  "code" varchar(50) collate pg_catalog.ucs_basic not null,
  "normalized_code" varchar(50) collate pg_catalog.ucs_basic not null,
  "name" varchar(255) collate pg_catalog.ucs_basic,
  "description" text collate pg_catalog.ucs_basic,
  "type" "discount_type" not null default 'FIXED_AMOUNT',
  "value" bigint not null,
  "percent_off" integer,
  "amount_off" bigint,
  "currency" varchar(3) collate pg_catalog.ucs_basic,
  "percent_basis_points" integer,
  "minimum_amount" bigint not null,
  "maximum_discount_amount" bigint not null,
  "max_uses" integer,
  "max_uses_per_customer" integer not null default 1,
  "duration" "discount_duration" not null default 'ONCE',
  "duration_in_months" integer,
  "starts_at" timestamp(6) with time zone,
  "expires_at" timestamp(6) with time zone,
  "applies_to_all_products" boolean not null default false,
  "applies_to_all_prices" boolean not null default false,
  "applies_to_all_customers" boolean not null default true,
  "first_time_customer_only" boolean not null default false,
  "active" boolean not null default true,
  "metadata" jsonb,
  "deleted" boolean not null default false,
  "deleted_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "discounts_value_positive_check" check ("value" > 0),
  constraint "discounts_currency_check" check (("currency" is null) OR ("currency" ~ '^[A-Z]{3}$')),
  constraint "discounts_value_by_type_check" check ((("type" = 'PERCENTAGE') AND ("percent_off" is not null) AND ("percent_off" >= 1) AND ("percent_off" <= 100) AND ("amount_off" is null)) OR (("type" = 'FIXED_AMOUNT') AND ("amount_off" is not null) AND ("amount_off" > 0) AND ("percent_off" is null) AND ("currency" is not null))),
  constraint "discounts_currency_required_for_amounts_check" check (("currency" is not null) OR (("amount_off" is null) AND ("minimum_amount" = 0) AND ("maximum_discount_amount" = 0))),
  constraint "discounts_duration_months_check" check ((("duration" = 'REPEATING') AND ("duration_in_months" is not null) AND ("duration_in_months" > 0)) OR ("duration" != 'REPEATING')),
  constraint "discounts_date_range_check" check (("starts_at" is null) OR ("expires_at" is null) OR ("starts_at" < "expires_at")),
  constraint "senly_domain_a9099c2a" check ("starts_at" is null or (isfinite("starts_at") and "starts_at" >= '1000-01-01 00:00:00.000000+00' and "starts_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_73d877b3" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_82f9160c" check ("deleted_at" is null or (isfinite("deleted_at") and "deleted_at" >= '1000-01-01 00:00:00.000000+00' and "deleted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_1dba95db" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_fa92d1b6" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "discounts_active_idx" on "discounts" ("active", "deleted");

create unique index "discounts_code_unique_idx" on "discounts" ("normalized_code") where "deleted" = false;

create table "discount_products" (
  "id" bigserial not null primary key,
  "discount_id" uuid not null,
  "product_id" uuid not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_25a3ac57" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "discount_products_discount_product_idx" on "discount_products" ("discount_id", "product_id");

create table "discount_prices" (
  "id" bigserial not null primary key,
  "discount_id" uuid not null,
  "price_id" uuid not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_7f127059" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "discount_prices_discount_price_idx" on "discount_prices" ("discount_id", "price_id");

create table "discount_customers" (
  "id" bigserial not null primary key,
  "discount_id" uuid not null,
  "customer_id" uuid not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_4655443e" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "discount_customers_discount_customer_idx" on "discount_customers" ("discount_id", "customer_id");

create table "discount_codes" (
  "id" uuid not null primary key,
  "discount_id" uuid not null,
  "code" varchar(50) collate pg_catalog.ucs_basic not null,
  "normalized_code" varchar(50) collate pg_catalog.ucs_basic not null,
  "max_uses" integer not null default 1,
  "customer_id" uuid,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_9dd4ad77" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_00c3c01a" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "discount_codes_discount_idx" on "discount_codes" ("discount_id");

create unique index "discount_codes_normalized_code_idx" on "discount_codes" ("normalized_code");

create table "discount_redemptions" (
  "id" uuid not null primary key,
  "discount_id" uuid not null,
  "customer_id" uuid not null,
  "invoice_id" uuid,
  "subscription_id" uuid,
  "discount_code_id" uuid,
  "discount_amount" bigint not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "discount_redemptions_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "senly_domain_1e095a7f" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "discount_redemptions_discount_idx" on "discount_redemptions" ("discount_id");

create index "discount_redemptions_customer_idx" on "discount_redemptions" ("customer_id");

create index "discount_redemptions_discount_customer_idx" on "discount_redemptions" ("discount_id", "customer_id");

create index "discount_redemptions_subscription_idx" on "discount_redemptions" ("subscription_id");

create index "discount_redemptions_discount_code_idx" on "discount_redemptions" ("discount_code_id");

create table "subscriptions" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "payment_method_id" uuid,
  "discount_id" uuid,
  "additional_discount_ids" jsonb not null default '[]'::jsonb,
  "status" "subscription_status_type" not null default 'INCOMPLETE',
  "current_period_start" timestamp(6) with time zone not null,
  "current_period_end" timestamp(6) with time zone not null,
  "trial_start" timestamp(6) with time zone,
  "trial_end" timestamp(6) with time zone,
  "cancel_at_period_end" boolean not null default false,
  "canceled_at" timestamp(6) with time zone,
  "cancel_at" timestamp(6) with time zone,
  "collection_method" "collection_method_type" not null default 'SEND_INVOICE',
  "days_until_due" integer,
  "ended_at" timestamp(6) with time zone,
  "pending_proration_adjustment" bigint not null default 0,
  "pending_proration_tax" bigint not null default 0,
  "metadata" jsonb,
  "test_clock_id" uuid,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  "paused_at" timestamp(6) with time zone,
  "resumes_at" timestamp(6) with time zone,
  "resume_prorated_period_end" timestamp(6) with time zone,
  "billing_cycle_anchor" timestamp(6) with time zone,
  "billing_time_zone" varchar(64) collate pg_catalog.ucs_basic not null default 'UTC',
  "final_invoice_due_at" timestamp(6) with time zone,
  "trial_reminder_sent_for" timestamp(6) with time zone,
  "renewal_reminder_sent_for" timestamp(6) with time zone,
  "trial_missing_payment_method" "trial_missing_payment_method_type" not null default 'CREATE_INVOICE',
  "usage_invoice_due_at" timestamp(6) with time zone,
  "usage_period_start" timestamp(6) with time zone,
  "usage_period_end" timestamp(6) with time zone,
  "billing_threshold_amount_gte" bigint,
  "dunning" jsonb,
  constraint "subscriptions_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "subscriptions_collection_method_days_check" check (("days_until_due" is null) OR ("days_until_due" > 0)),
  constraint "subscriptions_period_range_check" check ("current_period_start" < "current_period_end"),
  constraint "subscriptions_trial_range_check" check (("trial_start" is null) OR ("trial_end" is null) OR ("trial_start" < "trial_end")),
  constraint "senly_domain_151edab1" check ("current_period_start" is null or (isfinite("current_period_start") and "current_period_start" >= '1000-01-01 00:00:00.000000+00' and "current_period_start" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_acbc831c" check ("current_period_end" is null or (isfinite("current_period_end") and "current_period_end" >= '1000-01-01 00:00:00.000000+00' and "current_period_end" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_1e45b4e4" check ("trial_start" is null or (isfinite("trial_start") and "trial_start" >= '1000-01-01 00:00:00.000000+00' and "trial_start" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_6c3f3b29" check ("trial_end" is null or (isfinite("trial_end") and "trial_end" >= '1000-01-01 00:00:00.000000+00' and "trial_end" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_505723fa" check ("canceled_at" is null or (isfinite("canceled_at") and "canceled_at" >= '1000-01-01 00:00:00.000000+00' and "canceled_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_0fc490d1" check ("cancel_at" is null or (isfinite("cancel_at") and "cancel_at" >= '1000-01-01 00:00:00.000000+00' and "cancel_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_83a9b109" check ("ended_at" is null or (isfinite("ended_at") and "ended_at" >= '1000-01-01 00:00:00.000000+00' and "ended_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_720e63e1" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_68a73d54" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_55ac3de1" check ("paused_at" is null or (isfinite("paused_at") and "paused_at" >= '1000-01-01 00:00:00.000000+00' and "paused_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_9729f351" check ("resumes_at" is null or (isfinite("resumes_at") and "resumes_at" >= '1000-01-01 00:00:00.000000+00' and "resumes_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_7259845e" check ("resume_prorated_period_end" is null or (isfinite("resume_prorated_period_end") and "resume_prorated_period_end" >= '1000-01-01 00:00:00.000000+00' and "resume_prorated_period_end" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_1c74cccb" check ("billing_cycle_anchor" is null or (isfinite("billing_cycle_anchor") and "billing_cycle_anchor" >= '1000-01-01 00:00:00.000000+00' and "billing_cycle_anchor" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_dcb0b456" check ("final_invoice_due_at" is null or (isfinite("final_invoice_due_at") and "final_invoice_due_at" >= '1000-01-01 00:00:00.000000+00' and "final_invoice_due_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_87b33af1" check ("trial_reminder_sent_for" is null or (isfinite("trial_reminder_sent_for") and "trial_reminder_sent_for" >= '1000-01-01 00:00:00.000000+00' and "trial_reminder_sent_for" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_ef8165c9" check ("renewal_reminder_sent_for" is null or (isfinite("renewal_reminder_sent_for") and "renewal_reminder_sent_for" >= '1000-01-01 00:00:00.000000+00' and "renewal_reminder_sent_for" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_a2110a1f" check ("usage_invoice_due_at" is null or (isfinite("usage_invoice_due_at") and "usage_invoice_due_at" >= '1000-01-01 00:00:00.000000+00' and "usage_invoice_due_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_df5970bf" check ("usage_period_start" is null or (isfinite("usage_period_start") and "usage_period_start" >= '1000-01-01 00:00:00.000000+00' and "usage_period_start" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_22885786" check ("usage_period_end" is null or (isfinite("usage_period_end") and "usage_period_end" >= '1000-01-01 00:00:00.000000+00' and "usage_period_end" <= '9999-12-31 23:59:59.499999+00'))
);

create index "subscriptions_customer_status_idx" on "subscriptions" ("customer_id", "status");

create index "subscriptions_resumes_at_idx" on "subscriptions" ("resumes_at", "status");

create index "subscriptions_status_idx" on "subscriptions" ("status");

create index "subscriptions_discount_status_idx" on "subscriptions" ("discount_id", "status");

create index "subscriptions_payment_method_idx" on "subscriptions" ("payment_method_id");

create index "subscriptions_period_end_idx" on "subscriptions" ("current_period_end", "status");

create index "subscriptions_trial_end_idx" on "subscriptions" ("trial_end", "status");

create index "subscriptions_test_clock_idx" on "subscriptions" ("test_clock_id");

create table "subscription_items" (
  "id" uuid not null primary key,
  "subscription_id" uuid not null,
  "price_id" uuid not null,
  "quantity" integer not null default 1,
  "metadata" jsonb,
  "meter_id" uuid,
  "ended_at" timestamp(6) with time zone,
  "copied_from_item_id" uuid,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "subscription_items_quantity_check" check ("quantity" > 0),
  constraint "senly_domain_e40ca74b" check ("ended_at" is null or (isfinite("ended_at") and "ended_at" >= '1000-01-01 00:00:00.000000+00' and "ended_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_70939af7" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_d382ad9a" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "subscription_item_subscription_idx" on "subscription_items" ("subscription_id");

create index "subscription_item_price_idx" on "subscription_items" ("price_id");

create index "subscription_item_copied_from_item_idx" on "subscription_items" ("copied_from_item_id");

create index "subscription_item_meter_idx" on "subscription_items" ("meter_id");

create table "usage_records" (
  "id" uuid not null primary key,
  "subscription_id" uuid not null,
  "subscription_item_id" uuid not null,
  "price_id" uuid not null,
  "quantity" integer not null,
  "recorded_at" timestamp(6) with time zone not null,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "canceled_at" timestamp(6) with time zone,
  constraint "usage_records_quantity_check" check ("quantity" >= 0),
  constraint "senly_domain_0dc87367" check ("recorded_at" is null or (isfinite("recorded_at") and "recorded_at" >= '1000-01-01 00:00:00.000000+00' and "recorded_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_0bdbf979" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_0ebd9dc2" check ("canceled_at" is null or (isfinite("canceled_at") and "canceled_at" >= '1000-01-01 00:00:00.000000+00' and "canceled_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "usage_records_subscription_idx" on "usage_records" ("subscription_id", "recorded_at");

create index "usage_records_subscription_item_idx" on "usage_records" ("subscription_item_id", "recorded_at");

create index "usage_records_recorded_at_idx" on "usage_records" ("recorded_at");

create unique index "usage_records_idempotency_key_idx" on "usage_records" ("idempotency_key") where "idempotency_key" is not null;

create table "meters" (
  "id" uuid not null primary key,
  "name" varchar(255) collate pg_catalog.ucs_basic not null,
  "slug" varchar(255) collate pg_catalog.ucs_basic not null,
  "event_name" varchar(255) collate pg_catalog.ucs_basic not null,
  "filter" jsonb,
  "aggregation" "usage_aggregation_type" not null,
  "aggregation_property" varchar(255) collate pg_catalog.ucs_basic,
  "active" boolean not null default true,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "rollups_ready_at" timestamp(6) with time zone,
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "meters_aggregation_property_check" check ((("aggregation" = 'COUNT') AND ("aggregation_property" is null)) OR (("aggregation" != 'COUNT') AND ("aggregation_property" is not null))),
  constraint "senly_domain_ab8157bf" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_45090942" check ("rollups_ready_at" is null or (isfinite("rollups_ready_at") and "rollups_ready_at" >= '1000-01-01 00:00:00.000000+00' and "rollups_ready_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_3612a4a2" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "meters_event_name_idx" on "meters" ("event_name");

create index "meters_active_idx" on "meters" ("active");

create unique index "meters_slug_idx" on "meters" ("slug");

create table "usage_events" (
  "id" uuid not null primary key,
  "external_customer_id" varchar(255) collate pg_catalog.ucs_basic not null,
  "customer_id" uuid,
  "name" varchar(255) collate pg_catalog.ucs_basic not null,
  "properties" jsonb not null default '{}'::jsonb,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "timestamp" timestamp(6) with time zone not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "canceled_at" timestamp(6) with time zone,
  constraint "senly_domain_91916bba" check ("timestamp" is null or (isfinite("timestamp") and "timestamp" >= '1000-01-01 00:00:00.000000+00' and "timestamp" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_3a5dd2a6" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_5f739fa3" check ("canceled_at" is null or (isfinite("canceled_at") and "canceled_at" >= '1000-01-01 00:00:00.000000+00' and "canceled_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "usage_events_customer_name_idx" on "usage_events" ("external_customer_id", "name", "timestamp");

create index "usage_events_name_timestamp_idx" on "usage_events" ("name", "timestamp");

create index "usage_events_timestamp_id_idx" on "usage_events" ("timestamp", "id");

create index "usage_events_customer_id_idx" on "usage_events" ("customer_id");

create index "usage_events_customer_id_name_timestamp_idx" on "usage_events" ("customer_id", "name", "timestamp");

create unique index "usage_events_customer_idempotency_key_idx" on "usage_events" ("customer_id", "name", "idempotency_key") where "idempotency_key" is not null;

create table "meter_usage_rollups" (
  "id" uuid not null primary key,
  "meter_id" uuid not null,
  "customer_id" uuid not null,
  "bucket_start" timestamp(6) with time zone not null,
  "event_count" bigint not null default 0,
  "value_count" bigint not null default 0,
  "value_sum" bigint not null default 0,
  "min_value" bigint,
  "max_value" bigint,
  "last_value" bigint,
  "last_timestamp" timestamp(6) with time zone,
  "last_event_id" uuid,
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_dd7a6e45" check ("bucket_start" is null or (isfinite("bucket_start") and "bucket_start" >= '1000-01-01 00:00:00.000000+00' and "bucket_start" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_49a290c3" check ("last_timestamp" is null or (isfinite("last_timestamp") and "last_timestamp" >= '1000-01-01 00:00:00.000000+00' and "last_timestamp" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_06de87e1" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "meter_usage_rollups_bucket_idx" on "meter_usage_rollups" ("meter_id", "customer_id", "bucket_start");

create table "invoices" (
  "id" uuid not null primary key,
  "number" varchar(20) collate pg_catalog.ucs_basic,
  "payment_intent_id" uuid,
  "customer_id" uuid not null,
  "subscription_id" uuid,
  "payment_method_id" uuid,
  "status" "invoice_status" not null default 'DRAFT',
  "subtotal" bigint not null default 0,
  "tax" bigint not null default 0,
  "discount" bigint not null default 0,
  "total" bigint not null default 0,
  "amount_paid" bigint not null default 0,
  "amount_due" bigint not null default 0,
  "balance_applied" bigint not null default 0,
  "amount_credited" bigint not null default 0,
  "tax_credited" bigint not null default 0,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "period_start" timestamp(6) with time zone,
  "period_end" timestamp(6) with time zone,
  "due_date" timestamp(6) with time zone,
  "collection_method" "collection_method_type" not null default 'SEND_INVOICE',
  "auto_advance" boolean not null default true,
  "attempt_count" integer not null default 0,
  "next_payment_attempt" timestamp(6) with time zone,
  "dunning_started_at" timestamp(6) with time zone,
  "dunning_reminded_attempt" integer,
  "last_failure_code" varchar(100) collate pg_catalog.ucs_basic,
  "proration_purpose" varchar(20) collate pg_catalog.ucs_basic,
  "partial_payments" "invoice_partial_payments",
  "customer_name" varchar(255) collate pg_catalog.ucs_basic,
  "customer_email" varchar(255) collate pg_catalog.ucs_basic,
  "customer_phone" varchar(20) collate pg_catalog.ucs_basic,
  "payment_token" varchar(255) collate pg_catalog.ucs_basic,
  "description" text collate pg_catalog.ucs_basic,
  "metadata" jsonb,
  "external_references" jsonb,
  "finalized_at" timestamp(6) with time zone,
  "paid_at" timestamp(6) with time zone,
  "voided_at" timestamp(6) with time zone,
  "marked_uncollectible_at" timestamp(6) with time zone,
  "test_clock_id" uuid,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  "billing_reason" "invoice_billing_reason",
  "vat_basis" varchar(10) collate pg_catalog.ucs_basic,
  constraint "invoices_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "invoices_subtotal_non_negative_check" check ("subtotal" >= 0),
  constraint "invoices_tax_non_negative_check" check ("tax" >= 0),
  constraint "invoices_discount_non_negative_check" check ("discount" >= 0),
  constraint "invoices_total_non_negative_check" check ("total" >= 0),
  constraint "invoices_amount_due_non_negative_check" check ("amount_due" >= 0),
  constraint "invoices_amount_paid_check" check (("amount_paid" >= 0) AND ("amount_paid" <= "total")),
  constraint "invoices_number_check" check ((("finalized_at" is not null) != true) OR (("number" is not null))),
  constraint "invoices_balance_applied_non_negative_check" check ("balance_applied" >= 0),
  constraint "invoices_amount_credited_non_negative_check" check ("amount_credited" >= 0),
  constraint "invoices_tax_credited_non_negative_check" check ("tax_credited" >= 0),
  constraint "invoices_period_range_check" check (("period_start" is null) OR ("period_end" is null) OR ("period_start" < "period_end")),
  constraint "senly_domain_4cdfb83b" check ("period_start" is null or (isfinite("period_start") and "period_start" >= '1000-01-01 00:00:00.000000+00' and "period_start" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_67e7d2ba" check ("period_end" is null or (isfinite("period_end") and "period_end" >= '1000-01-01 00:00:00.000000+00' and "period_end" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_e9531146" check ("due_date" is null or (isfinite("due_date") and "due_date" >= '1000-01-01 00:00:00.000000+00' and "due_date" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_e53089a7" check ("next_payment_attempt" is null or (isfinite("next_payment_attempt") and "next_payment_attempt" >= '1000-01-01 00:00:00.000000+00' and "next_payment_attempt" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_928d574c" check ("dunning_started_at" is null or (isfinite("dunning_started_at") and "dunning_started_at" >= '1000-01-01 00:00:00.000000+00' and "dunning_started_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_7e7d9def" check ("finalized_at" is null or (isfinite("finalized_at") and "finalized_at" >= '1000-01-01 00:00:00.000000+00' and "finalized_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_b23d5829" check ("paid_at" is null or (isfinite("paid_at") and "paid_at" >= '1000-01-01 00:00:00.000000+00' and "paid_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_360b375a" check ("voided_at" is null or (isfinite("voided_at") and "voided_at" >= '1000-01-01 00:00:00.000000+00' and "voided_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_be0fbdab" check ("marked_uncollectible_at" is null or (isfinite("marked_uncollectible_at") and "marked_uncollectible_at" >= '1000-01-01 00:00:00.000000+00' and "marked_uncollectible_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_26c365bd" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_4d234598" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "invoices_customer_status_idx" on "invoices" ("customer_id", "status");

create index "invoices_payment_intent_idx" on "invoices" ("payment_intent_id");

create index "invoices_subscription_idx" on "invoices" ("subscription_id");

create index "invoices_status_idx" on "invoices" ("status");

create index "invoices_customer_id_idx" on "invoices" ("customer_id", "id");

create index "invoices_due_date_idx" on "invoices" ("due_date", "status");

create index "invoices_next_attempt_idx" on "invoices" ("next_payment_attempt", "status");

create index "invoices_finalized_at_idx" on "invoices" ("finalized_at");

create index "invoices_voided_at_idx" on "invoices" ("voided_at");

create index "invoices_marked_uncollectible_at_idx" on "invoices" ("marked_uncollectible_at");

create index "invoices_test_clock_idx" on "invoices" ("test_clock_id");

create unique index "invoices_number_idx" on "invoices" ("number") where "number" is not null;

create unique index "invoices_payment_token_idx" on "invoices" ("payment_token") where "payment_token" is not null;

create unique index "invoices_subscription_period_idx" on "invoices" ("subscription_id", "period_start") where ("subscription_id" is not null) AND ("period_start" is not null) AND ("status" != 'VOID') AND ("proration_purpose" is null);

create table "invoice_line_items" (
  "id" bigserial not null primary key,
  "invoice_id" uuid not null,
  "subscription_item_id" uuid,
  "price_id" uuid,
  "meter_id" uuid,
  "discount_id" uuid,
  "description" text collate pg_catalog.ucs_basic not null,
  "quantity" bigint not null,
  "unit_amount" bigint not null,
  "amount" bigint not null,
  "discount_amount" bigint not null default 0,
  "tax_amount" bigint not null default 0,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "period_start" timestamp(6) with time zone,
  "period_end" timestamp(6) with time zone,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "invoice_line_items_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "invoice_line_items_quantity_check" check ("quantity" >= 0),
  constraint "senly_domain_6ff0e0a4" check ("period_start" is null or (isfinite("period_start") and "period_start" >= '1000-01-01 00:00:00.000000+00' and "period_start" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_192500e9" check ("period_end" is null or (isfinite("period_end") and "period_end" >= '1000-01-01 00:00:00.000000+00' and "period_end" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_de204076" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "invoice_line_items_invoice_idx" on "invoice_line_items" ("invoice_id");

create index "invoice_line_items_subscription_item_idx" on "invoice_line_items" ("subscription_item_id");

create index "invoice_line_items_price_idx" on "invoice_line_items" ("price_id");

create table "events" (
  "id" uuid not null primary key,
  "type" varchar(255) collate pg_catalog.ucs_basic not null,
  "data" jsonb not null,
  "object_type" varchar(50) collate pg_catalog.ucs_basic,
  "object_id" varchar(255) collate pg_catalog.ucs_basic,
  "sequence" integer,
  "api_version" varchar(20) collate pg_catalog.ucs_basic not null,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "delivery_count" integer not null default 0,
  "last_delivered_at" timestamp(6) with time zone,
  "last_delivery_status" varchar(50) collate pg_catalog.ucs_basic,
  "successful_deliveries" integer not null default 0,
  "failed_deliveries" integer not null default 0,
  "request_id" varchar(255) collate pg_catalog.ucs_basic,
  "data_redacted_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_3ae45ca3" check ("last_delivered_at" is null or (isfinite("last_delivered_at") and "last_delivered_at" >= '1000-01-01 00:00:00.000000+00' and "last_delivered_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_031e2221" check ("data_redacted_at" is null or (isfinite("data_redacted_at") and "data_redacted_at" >= '1000-01-01 00:00:00.000000+00' and "data_redacted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_11da8dd6" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "events_type_idx" on "events" ("type");

create index "events_type_created_idx" on "events" ("type", "created_at", "id");

create index "events_object_idx" on "events" ("object_type", "object_id");

create index "events_created_at_idx" on "events" ("created_at");

create index "events_redaction_idx" on "events" ("data_redacted_at", "created_at");

create unique index "events_object_sequence_idx" on "events" ("object_type", "object_id", "sequence") where "sequence" is not null;

create unique index "events_idempotency_key_idx" on "events" ("idempotency_key") where "idempotency_key" is not null;

create table "idempotency_records" (
  "id" uuid not null primary key,
  "scope" varchar(100) collate pg_catalog.ucs_basic not null,
  "key" varchar(255) collate pg_catalog.ucs_basic not null,
  "request_hash" varchar(128) collate pg_catalog.ucs_basic not null,
  "status" varchar(20) collate pg_catalog.ucs_basic not null,
  "response_body" text collate pg_catalog.ucs_basic,
  "response_status" integer,
  "error_body" text collate pg_catalog.ucs_basic,
  "locked_until" timestamp(6) with time zone,
  "completed_at" timestamp(6) with time zone,
  "failed_at" timestamp(6) with time zone,
  "expires_at" timestamp(6) with time zone not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_8b714e1a" check ("locked_until" is null or (isfinite("locked_until") and "locked_until" >= '1000-01-01 00:00:00.000000+00' and "locked_until" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_d87fc0a4" check ("completed_at" is null or (isfinite("completed_at") and "completed_at" >= '1000-01-01 00:00:00.000000+00' and "completed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_0258eb8a" check ("failed_at" is null or (isfinite("failed_at") and "failed_at" >= '1000-01-01 00:00:00.000000+00' and "failed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_cfbcb91b" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_3c130323" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_1a88f15e" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "idempotency_records_status_idx" on "idempotency_records" ("status");

create index "idempotency_records_expires_at_idx" on "idempotency_records" ("expires_at");

create unique index "idempotency_records_scope_key_idx" on "idempotency_records" ("scope", "key");

create table "webhook_endpoints" (
  "id" uuid not null primary key,
  "url" varchar(600) collate pg_catalog.ucs_basic not null,
  "description" text collate pg_catalog.ucs_basic,
  "enabled_events" jsonb not null,
  "is_active" boolean not null default true,
  "event_shape" "webhook_event_shape" not null default 'snapshot',
  "api_version" varchar(20) collate pg_catalog.ucs_basic not null,
  "secret_sealed" text collate pg_catalog.ucs_basic not null,
  "previous_secret_sealed" text collate pg_catalog.ucs_basic,
  "previous_secret_expires_at" timestamp(6) with time zone,
  "disabled_reason" "webhook_endpoint_disabled_reason",
  "disabled_at" timestamp(6) with time zone,
  "failing_since" timestamp(6) with time zone,
  "consecutive_failures" integer not null default 0,
  "throttled_until" timestamp(6) with time zone,
  "metadata" jsonb,
  "deleted" boolean not null default false,
  "deleted_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "webhook_endpoint_consecutive_failures_check" check ("consecutive_failures" >= 0),
  constraint "webhook_endpoint_url_format_check" check ("url" like 'https://%'),
  constraint "senly_domain_852a1928" check ("previous_secret_expires_at" is null or (isfinite("previous_secret_expires_at") and "previous_secret_expires_at" >= '1000-01-01 00:00:00.000000+00' and "previous_secret_expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_f86514fd" check ("disabled_at" is null or (isfinite("disabled_at") and "disabled_at" >= '1000-01-01 00:00:00.000000+00' and "disabled_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_dae131bc" check ("failing_since" is null or (isfinite("failing_since") and "failing_since" >= '1000-01-01 00:00:00.000000+00' and "failing_since" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_c10c6fb2" check ("throttled_until" is null or (isfinite("throttled_until") and "throttled_until" >= '1000-01-01 00:00:00.000000+00' and "throttled_until" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_6d50e04c" check ("deleted_at" is null or (isfinite("deleted_at") and "deleted_at" >= '1000-01-01 00:00:00.000000+00' and "deleted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_09d5481b" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_2d8e3af6" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "webhook_endpoint_active_idx" on "webhook_endpoints" ("is_active", "deleted");

create unique index "webhook_endpoint_url_idx" on "webhook_endpoints" ("url") where "deleted" = false;

create table "webhook_deliveries" (
  "id" uuid not null primary key,
  "endpoint_id" uuid not null,
  "event_id" uuid not null,
  "url" varchar(2048) collate pg_catalog.ucs_basic not null,
  "payload" jsonb not null,
  "headers" jsonb,
  "status_code" integer,
  "response_body" text collate pg_catalog.ucs_basic,
  "response_time_ms" integer,
  "error" text collate pg_catalog.ucs_basic,
  "status" "webhook_event_status" not null default 'PENDING',
  "attempts" integer not null default 0,
  "next_retry_at" timestamp(6) with time zone,
  "delivered_at" timestamp(6) with time zone,
  "trigger" "webhook_trigger" not null default 'SYSTEM',
  "payload_redacted_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "webhook_deliveries_attempts_check" check ("attempts" >= 0),
  constraint "senly_domain_a43f5e15" check ("next_retry_at" is null or (isfinite("next_retry_at") and "next_retry_at" >= '1000-01-01 00:00:00.000000+00' and "next_retry_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_caec8f13" check ("delivered_at" is null or (isfinite("delivered_at") and "delivered_at" >= '1000-01-01 00:00:00.000000+00' and "delivered_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_9555f80c" check ("payload_redacted_at" is null or (isfinite("payload_redacted_at") and "payload_redacted_at" >= '1000-01-01 00:00:00.000000+00' and "payload_redacted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_2624f86f" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_25025032" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "webhook_deliveries_endpoint_idx" on "webhook_deliveries" ("endpoint_id", "created_at");

create index "webhook_deliveries_event_idx" on "webhook_deliveries" ("event_id");

create index "webhook_deliveries_status_idx" on "webhook_deliveries" ("status", "created_at");

create index "webhook_deliveries_retry_idx" on "webhook_deliveries" ("status", "next_retry_at");

create index "webhook_deliveries_redaction_idx" on "webhook_deliveries" ("payload_redacted_at", "created_at");

create table "checkout_sessions" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "customer_email" varchar(255) collate pg_catalog.ucs_basic not null,
  "agent_order_id" uuid,
  "mode" "checkout_session" not null default 'PAYMENT',
  "status" "checkout_session_status" not null default 'OPEN',
  "success_url" varchar(2048) collate pg_catalog.ucs_basic,
  "cancel_url" varchar(2048) collate pg_catalog.ucs_basic,
  "public_token" varchar(255) collate pg_catalog.ucs_basic,
  "checkout_path" varchar(2048) collate pg_catalog.ucs_basic,
  "checkout_url" varchar(2048) collate pg_catalog.ucs_basic,
  "payment_intent_id" uuid,
  "subscription_id" uuid,
  "payment_link_id" uuid,
  "discount_id" uuid,
  "discount_code_id" uuid,
  "additional_discounts" jsonb not null default '[]'::jsonb,
  "allow_promotion_codes" boolean not null default false,
  "trial_period_days" integer,
  "expires_at" timestamp(6) with time zone not null,
  "completed_at" timestamp(6) with time zone,
  "metadata" jsonb,
  "internal_metadata" jsonb,
  "test_clock_id" uuid,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "checkout_sessions_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "checkout_session_completed_at_check" check ((("status" = 'COMPLETE') != true) OR (("completed_at" is not null))),
  constraint "checkout_session_link_fields_check" check ((("public_token" is null) AND ("checkout_path" is null) AND ("checkout_url" is null)) OR (("public_token" is not null) AND ("checkout_path" is not null) AND ("checkout_url" is not null))),
  constraint "senly_domain_09a3329b" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_60ee9624" check ("completed_at" is null or (isfinite("completed_at") and "completed_at" >= '1000-01-01 00:00:00.000000+00' and "completed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_75f97ca3" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_546f6ade" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "checkout_session_customer_idx" on "checkout_sessions" ("customer_id");

create index "checkout_session_status_idx" on "checkout_sessions" ("status");

create index "checkout_session_expires_at_idx" on "checkout_sessions" ("expires_at", "status");

create index "checkout_session_payment_link_idx" on "checkout_sessions" ("payment_link_id", "status", "expires_at");

create index "checkout_sessions_test_clock_idx" on "checkout_sessions" ("test_clock_id");

create unique index "checkout_session_public_token_idx" on "checkout_sessions" ("public_token") where "public_token" is not null;

create unique index "checkout_session_agent_order_idx" on "checkout_sessions" ("agent_order_id") where "agent_order_id" is not null;

create table "checkout_session_line_items" (
  "id" bigserial not null primary key,
  "session_id" uuid not null,
  "price_id" uuid not null,
  "quantity" integer not null default 1,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "checkout_session_line_item_quantity_check" check ("quantity" > 0),
  constraint "senly_domain_a87a35f0" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "checkout_session_line_item_session_idx" on "checkout_session_line_items" ("session_id");

create index "checkout_session_line_item_price_idx" on "checkout_session_line_items" ("price_id");

create table "payment_intents" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "amount" bigint not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "status" "payment_intent_status" not null default 'REQUIRES_CONFIRMATION',
  "subscription_id" uuid,
  "invoice_id" uuid,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic,
  "description" text collate pg_catalog.ucs_basic,
  "metadata" jsonb,
  "completed_at" timestamp(6) with time zone,
  "canceled_at" timestamp(6) with time zone,
  "test_clock_id" uuid,
  "latest_attempt_id" uuid,
  "amount_received" bigint not null default 0,
  "reconciliation_required_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "payment_intents_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "payment_intent_amount_check" check ("amount" > 0),
  constraint "payment_intent_amount_received_check" check ("amount_received" >= 0),
  constraint "payment_intent_completed_at_check" check ((("status" = 'SUCCEEDED') != true) OR (("completed_at" is not null))),
  constraint "payment_intent_canceled_at_check" check ((("status" = 'CANCELED') != true) OR (("canceled_at" is not null))),
  constraint "senly_domain_d679984e" check ("completed_at" is null or (isfinite("completed_at") and "completed_at" >= '1000-01-01 00:00:00.000000+00' and "completed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_df8809a6" check ("canceled_at" is null or (isfinite("canceled_at") and "canceled_at" >= '1000-01-01 00:00:00.000000+00' and "canceled_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_80402078" check ("reconciliation_required_at" is null or (isfinite("reconciliation_required_at") and "reconciliation_required_at" >= '1000-01-01 00:00:00.000000+00' and "reconciliation_required_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_c1e2863d" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_e8426618" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "payment_intent_customer_idx" on "payment_intents" ("customer_id");

create index "payment_intent_status_idx" on "payment_intents" ("status", "created_at");

create index "payment_intent_status_updated_idx" on "payment_intents" ("status", "updated_at");

create index "payment_intent_status_completed_idx" on "payment_intents" ("status", "completed_at");

create index "payment_intent_invoice_idx" on "payment_intents" ("invoice_id");

create index "payment_intent_subscription_idx" on "payment_intents" ("subscription_id");

create index "payment_intent_customer_status_idx" on "payment_intents" ("customer_id", "status");

create index "payment_intents_test_clock_idx" on "payment_intents" ("test_clock_id");

create index "payment_intent_latest_attempt_idx" on "payment_intents" ("latest_attempt_id");

create unique index "payment_intent_idempotency_key_idx" on "payment_intents" ("idempotency_key") where "idempotency_key" is not null;

create unique index "payment_intent_open_invoice_idx" on "payment_intents" ("invoice_id") where ("invoice_id" is not null) AND ("status" in ('REQUIRES_CONFIRMATION', 'PROCESSING', 'REQUIRES_ACTION'));

create table "transactions" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "payment_intent_id" uuid not null,
  "amount" bigint not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "type" "transaction_type" not null default 'PAYMENT',
  "status" "transaction_status" not null default 'PENDING',
  "provider" varchar(50) collate pg_catalog.ucs_basic not null,
  "provider_reference" varchar(255) collate pg_catalog.ucs_basic not null,
  "provider_metadata" jsonb,
  "description" text collate pg_catalog.ucs_basic,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "transactions_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "transactions_amount_check" check ("amount" > 0),
  constraint "senly_domain_cfdace6a" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_11667663" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "transactions_customer_idx" on "transactions" ("customer_id", "created_at");

create index "transactions_payment_intent_idx" on "transactions" ("payment_intent_id");

create index "transactions_status_idx" on "transactions" ("status", "created_at");

create index "transactions_customer_type_status_idx" on "transactions" ("customer_id", "type", "status");

create unique index "transactions_provider_reference_key" on "transactions" ("provider", "provider_reference");

create table "payment_receipts" (
  "id" uuid not null primary key,
  "provider" varchar(50) collate pg_catalog.ucs_basic not null,
  "provider_transaction_id" varchar(255) collate pg_catalog.ucs_basic not null,
  "payment_reference" varchar(255) collate pg_catalog.ucs_basic not null,
  "amount" bigint not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "provider_transaction_time" varchar(14) collate pg_catalog.ucs_basic not null,
  "receiver_reference" varchar(255) collate pg_catalog.ucs_basic,
  "account_balance_snapshot" varchar(255) collate pg_catalog.ucs_basic,
  "external_reference" varchar(255) collate pg_catalog.ucs_basic,
  "payer_phone_number" varchar(255) collate pg_catalog.ucs_basic not null,
  "normalized_payer_phone_number" varchar(20) collate pg_catalog.ucs_basic,
  "payer_is_masked" boolean not null default false,
  "payer_first_name" varchar(255) collate pg_catalog.ucs_basic,
  "payer_middle_name" varchar(255) collate pg_catalog.ucs_basic,
  "payer_last_name" varchar(255) collate pg_catalog.ucs_basic,
  "matched_invoice_id" uuid,
  "payment_intent_id" uuid,
  "transaction_record_id" uuid,
  "simulated" boolean not null default false,
  "status" "payment_receipt_status" not null,
  "status_changes" jsonb not null,
  "network" varchar(64) collate pg_catalog.ucs_basic not null,
  "asset_id" varchar(128) collate pg_catalog.ucs_basic not null,
  "asset_amount" decimal(38, 0) not null,
  "payer_type" varchar(32) collate pg_catalog.ucs_basic,
  "payer_identifier" varchar(255) collate pg_catalog.ucs_basic,
  "payer_hash" varchar(64) collate pg_catalog.ucs_basic,
  "payer_removed_at" timestamp(6) with time zone,
  "account" varchar(128) collate pg_catalog.ucs_basic not null,
  "occurred_at" timestamp(6) with time zone not null,
  "settled_at" timestamp(6) with time zone,
  "settled_amount" bigint,
  "settled_currency" varchar(3) collate pg_catalog.ucs_basic,
  "review_reason" varchar(64) collate pg_catalog.ucs_basic,
  "raw" jsonb not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "payment_receipts_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "payment_receipts_amount_check" check ("amount" > 0),
  constraint "payment_receipts_settled_amount_check" check (("settled_amount" is null) OR ("settled_amount" > 0)),
  constraint "payment_receipts_settled_currency_check" check (("settled_currency" is null) OR ("settled_currency" ~ '^[A-Z]{3}$')),
  constraint "payment_receipts_settled_pair_check" check ((("settled_amount" is null) AND ("settled_currency" is null)) OR (("settled_amount" is not null) AND ("settled_currency" is not null))),
  constraint "senly_domain_30f04881" check ("payer_removed_at" is null or (isfinite("payer_removed_at") and "payer_removed_at" >= '1000-01-01 00:00:00.000000+00' and "payer_removed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_bf50c3b8" check ("occurred_at" is null or (isfinite("occurred_at") and "occurred_at" >= '1000-01-01 00:00:00.000000+00' and "occurred_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_875dea44" check ("settled_at" is null or (isfinite("settled_at") and "settled_at" >= '1000-01-01 00:00:00.000000+00' and "settled_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_26cd898f" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_6f6e86d2" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "payment_receipts_payment_reference_idx" on "payment_receipts" ("payment_reference");

create index "payment_receipts_invoice_idx" on "payment_receipts" ("matched_invoice_id");

create index "payment_receipts_payment_intent_idx" on "payment_receipts" ("payment_intent_id");

create index "payment_receipts_transaction_record_idx" on "payment_receipts" ("transaction_record_id");

create index "payment_receipts_payer_retention_idx" on "payment_receipts" ("payer_type", "payer_removed_at", "settled_at");

create index "payment_receipts_payer_retention_updated_idx" on "payment_receipts" ("payer_type", "payer_removed_at", "updated_at");

create index "payment_receipts_network_transaction_account_idx" on "payment_receipts" ("network", "provider_transaction_id", "account");

create unique index "payment_receipts_provider_network_receipt_idx" on "payment_receipts" ("provider", "network", "provider_transaction_id");

create table "payment_receipt_allocations" (
  "id" uuid not null primary key,
  "receipt_id" uuid not null,
  "payment_intent_id" uuid not null,
  "attempt_id" uuid,
  "amount" bigint not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "payment_receipt_allocations_amount_check" check ("amount" > 0),
  constraint "payment_receipt_allocations_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "senly_domain_c8d58768" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "payment_receipt_allocations_intent_idx" on "payment_receipt_allocations" ("payment_intent_id");

create index "payment_receipt_allocations_attempt_idx" on "payment_receipt_allocations" ("attempt_id");

create unique index "payment_receipt_allocations_receipt_intent_idx" on "payment_receipt_allocations" ("receipt_id", "payment_intent_id");

create table "provider_event_records" (
  "id" uuid not null primary key,
  "provider" varchar(50) collate pg_catalog.ucs_basic not null,
  "provider_account_id" varchar(255) collate pg_catalog.ucs_basic not null,
  "event_id" varchar(255) collate pg_catalog.ucs_basic not null,
  "event_type" varchar(100) collate pg_catalog.ucs_basic not null,
  "payment_intent_id" uuid,
  "checkout_session_id" uuid,
  "raw_payload" text collate pg_catalog.ucs_basic not null,
  "provider_receipt_number" varchar(64) collate pg_catalog.ucs_basic,
  "payload_hash" varchar(128) collate pg_catalog.ucs_basic not null,
  "status" varchar(20) collate pg_catalog.ucs_basic not null,
  "processed_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_e8157ad4" check ("processed_at" is null or (isfinite("processed_at") and "processed_at" >= '1000-01-01 00:00:00.000000+00' and "processed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_038a0e10" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_fa567099" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "provider_event_records_payment_intent_idx" on "provider_event_records" ("payment_intent_id");

create index "provider_event_records_status_idx" on "provider_event_records" ("status");

create index "provider_event_records_stk_receipt_idx" on "provider_event_records" ("event_type", "provider_receipt_number");

create index "provider_event_records_checkout_session_idx" on "provider_event_records" ("checkout_session_id");

create unique index "provider_event_records_provider_event_idx" on "provider_event_records" ("provider", "provider_account_id", "event_id");

create table "agent_quotes" (
  "id" uuid not null primary key,
  "agent_identity_id" uuid not null,
  "authorization_policy_id" uuid not null,
  "customer_id" uuid not null,
  "mode" "checkout_session" not null default 'PAYMENT',
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "provider" varchar(50) collate pg_catalog.ucs_basic not null,
  "status" "agent_quote_status" not null default 'OPEN',
  "total_amount" bigint not null,
  "approval_required" boolean not null default true,
  "line_items" jsonb not null,
  "expires_at" timestamp(6) with time zone not null,
  "accepted_at" timestamp(6) with time zone,
  "metadata" jsonb not null default '{}'::jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "agent_quotes_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "agent_quotes_approval_required_check" check ("approval_required" = true),
  constraint "agent_quotes_total_amount_check" check ("total_amount" > 0),
  constraint "senly_domain_91868830" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_efbab7a3" check ("accepted_at" is null or (isfinite("accepted_at") and "accepted_at" >= '1000-01-01 00:00:00.000000+00' and "accepted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_47295efc" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_2703a27d" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "agent_quotes_identity_idx" on "agent_quotes" ("agent_identity_id", "created_at");

create index "agent_quotes_status_idx" on "agent_quotes" ("status", "expires_at");

create index "agent_quotes_customer_idx" on "agent_quotes" ("customer_id");

create table "agent_orders" (
  "id" uuid not null primary key,
  "quote_id" uuid not null,
  "agent_identity_id" uuid not null,
  "authorization_policy_id" uuid not null,
  "customer_id" uuid not null,
  "mode" "checkout_session" not null default 'PAYMENT',
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "provider" varchar(50) collate pg_catalog.ucs_basic not null,
  "status" "agent_order_status" not null default 'REQUIRES_APPROVAL',
  "total_amount" bigint not null,
  "approval_required" boolean not null default true,
  "required_approvals" integer not null default 1,
  "approval_count" integer not null default 0,
  "approval_expires_at" timestamp(6) with time zone not null,
  "line_items" jsonb not null,
  "approved_at" timestamp(6) with time zone,
  "approved_by_type" varchar(50) collate pg_catalog.ucs_basic,
  "approved_by_id" varchar(255) collate pg_catalog.ucs_basic,
  "rejected_at" timestamp(6) with time zone,
  "rejected_by_type" varchar(50) collate pg_catalog.ucs_basic,
  "rejected_by_id" varchar(255) collate pg_catalog.ucs_basic,
  "rejection_reason" text collate pg_catalog.ucs_basic,
  "checkout_session_id" uuid,
  "payment_intent_id" uuid,
  "invoice_id" uuid,
  "metadata" jsonb not null default '{}'::jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "agent_orders_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "agent_orders_approval_required_check" check ("approval_required" = true),
  constraint "agent_orders_attestor_type_check" check ((("approved_by_type" is null) OR ("approved_by_type" = 'human')) AND (("rejected_by_type" is null) OR ("rejected_by_type" = 'human'))),
  constraint "agent_orders_required_approvals_check" check ("required_approvals" > 0),
  constraint "agent_orders_approval_count_check" check (("approval_count" >= 0) AND ("approval_count" <= "required_approvals")),
  constraint "agent_orders_rejected_at_check" check ((("status" = 'REJECTED') != true) OR (("rejected_at" is not null))),
  constraint "agent_orders_rejected_by_type_check" check ((("status" = 'REJECTED') != true) OR (("rejected_by_type" is not null))),
  constraint "agent_orders_rejected_by_id_check" check ((("status" = 'REJECTED') != true) OR (("rejected_by_id" is not null))),
  constraint "agent_orders_rejection_reason_check" check ((("status" = 'REJECTED') != true) OR (("rejection_reason" is not null))),
  constraint "agent_orders_total_amount_check" check ("total_amount" > 0),
  constraint "senly_domain_c1bc2cf4" check ("approval_expires_at" is null or (isfinite("approval_expires_at") and "approval_expires_at" >= '1000-01-01 00:00:00.000000+00' and "approval_expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_24c549ad" check ("approved_at" is null or (isfinite("approved_at") and "approved_at" >= '1000-01-01 00:00:00.000000+00' and "approved_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_88409f92" check ("rejected_at" is null or (isfinite("rejected_at") and "rejected_at" >= '1000-01-01 00:00:00.000000+00' and "rejected_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_48eb291c" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_d293f19d" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "agent_orders_identity_idx" on "agent_orders" ("agent_identity_id", "created_at");

create index "agent_orders_status_idx" on "agent_orders" ("status", "created_at");

create index "agent_orders_customer_idx" on "agent_orders" ("customer_id");

create index "agent_orders_checkout_session_idx" on "agent_orders" ("checkout_session_id");

create unique index "agent_orders_quote_idx" on "agent_orders" ("quote_id");

create table "agent_order_approvals" (
  "id" uuid not null primary key,
  "agent_order_id" uuid not null,
  "approved_by_type" varchar(50) collate pg_catalog.ucs_basic not null default 'human',
  "approved_by_id" varchar(255) collate pg_catalog.ucs_basic not null,
  "metadata" jsonb not null default '{}'::jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "agent_order_approvals_type_check" check ("approved_by_type" = 'human'),
  constraint "senly_domain_7da3de7c" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "agent_order_approvals_order_created_idx" on "agent_order_approvals" ("agent_order_id", "created_at");

create unique index "agent_order_approvals_order_approver_idx" on "agent_order_approvals" ("agent_order_id", "approved_by_id");

create table "audit_logs" (
  "id" uuid not null primary key,
  "action" "audit_action" not null,
  "actor_type" "audit_actor" not null,
  "actor_id" varchar(255) collate pg_catalog.ucs_basic,
  "object_type" varchar(50) collate pg_catalog.ucs_basic not null,
  "object_id" varchar(255) collate pg_catalog.ucs_basic not null,
  "changes" jsonb,
  "ip_address" varchar(45) collate pg_catalog.ucs_basic,
  "user_agent" text collate pg_catalog.ucs_basic,
  "api_version" varchar(20) collate pg_catalog.ucs_basic,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_9d8f9f60" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "audit_log_action_idx" on "audit_logs" ("action", "created_at");

create index "audit_log_actor_idx" on "audit_logs" ("actor_type", "actor_id");

create index "audit_log_object_idx" on "audit_logs" ("object_type", "object_id", "created_at");

create index "audit_log_created_at_idx" on "audit_logs" ("created_at");

create table "subscription_schedules" (
  "id" uuid not null primary key,
  "subscription_id" uuid not null,
  "customer_id" uuid not null,
  "status" "subscription_schedule_status" not null default 'PENDING',
  "phases" jsonb not null default '[]'::jsonb,
  "applied_phases" integer not null default 0,
  "next_phase_at" timestamp(6) with time zone,
  "completed_at" timestamp(6) with time zone,
  "canceled_at" timestamp(6) with time zone,
  "failed_at" timestamp(6) with time zone,
  "last_error" jsonb,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "subscription_schedule_applied_phases_non_negative" check ("applied_phases" >= 0),
  constraint "senly_domain_c933de10" check ("next_phase_at" is null or (isfinite("next_phase_at") and "next_phase_at" >= '1000-01-01 00:00:00.000000+00' and "next_phase_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_20dccbfe" check ("completed_at" is null or (isfinite("completed_at") and "completed_at" >= '1000-01-01 00:00:00.000000+00' and "completed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_4abdc576" check ("canceled_at" is null or (isfinite("canceled_at") and "canceled_at" >= '1000-01-01 00:00:00.000000+00' and "canceled_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_71c31a5c" check ("failed_at" is null or (isfinite("failed_at") and "failed_at" >= '1000-01-01 00:00:00.000000+00' and "failed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_98d7642d" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_f16d02a8" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "subscription_schedule_subscription_idx" on "subscription_schedules" ("subscription_id");

create index "subscription_schedule_customer_idx" on "subscription_schedules" ("customer_id");

create index "subscription_schedule_status_next_phase_idx" on "subscription_schedules" ("status", "next_phase_at");

create unique index "subscription_schedule_pending_idx" on "subscription_schedules" ("subscription_id") where "status" = 'PENDING';

create table "refunds" (
  "id" uuid not null primary key,
  "payment_intent_id" uuid not null,
  "transaction_id" uuid,
  "customer_id" uuid not null,
  "amount" bigint not null,
  "from_balance" boolean not null default false,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "reason" "refund_reason" not null default 'OTHER',
  "status" "refund_status" not null default 'PENDING',
  "provider" varchar(50) collate pg_catalog.ucs_basic not null,
  "reference" varchar(100) collate pg_catalog.ucs_basic,
  "provider_reference" varchar(255) collate pg_catalog.ucs_basic,
  "send_status" "provider_request_status" not null default 'not_sent',
  "sent_at" timestamp(6) with time zone,
  "provider_metadata" jsonb,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic,
  "last_error" jsonb,
  "description" text collate pg_catalog.ucs_basic,
  "metadata" jsonb,
  "succeeded_at" timestamp(6) with time zone,
  "failed_at" timestamp(6) with time zone,
  "canceled_at" timestamp(6) with time zone,
  "test_clock_id" uuid,
  "network" varchar(64) collate pg_catalog.ucs_basic,
  "provider_receipt" varchar(255) collate pg_catalog.ucs_basic,
  "destination" varchar(255) collate pg_catalog.ucs_basic,
  "destination_override" boolean not null default false,
  "source_override" boolean not null default false,
  "sent_from" varchar(255) collate pg_catalog.ucs_basic,
  "review_required_at" timestamp(6) with time zone,
  "review_reason" varchar(64) collate pg_catalog.ucs_basic,
  "transfer_status" "refund_transfer_status",
  "transfer_not_found_since" timestamp(6) with time zone,
  "transfer_checked_at" timestamp(6) with time zone,
  "screening_result" varchar(32) collate pg_catalog.ucs_basic,
  "screened_at" timestamp(6) with time zone,
  "payer_type" varchar(32) collate pg_catalog.ucs_basic,
  "payer_identifier" varchar(255) collate pg_catalog.ucs_basic,
  "payer_hash" varchar(64) collate pg_catalog.ucs_basic,
  "payer_removed_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "refunds_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "refunds_amount_check" check ("amount" > 0),
  constraint "refunds_succeeded_at_check" check ((("status" = 'SUCCEEDED') != true) OR (("succeeded_at" is not null))),
  constraint "refunds_failed_at_check" check ((("status" = 'FAILED') != true) OR (("failed_at" is not null))),
  constraint "refunds_canceled_at_check" check ((("status" = 'CANCELED') != true) OR (("canceled_at" is not null))),
  constraint "senly_domain_cae93f1c" check ("sent_at" is null or (isfinite("sent_at") and "sent_at" >= '1000-01-01 00:00:00.000000+00' and "sent_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_27cbbcd5" check ("succeeded_at" is null or (isfinite("succeeded_at") and "succeeded_at" >= '1000-01-01 00:00:00.000000+00' and "succeeded_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_de722941" check ("failed_at" is null or (isfinite("failed_at") and "failed_at" >= '1000-01-01 00:00:00.000000+00' and "failed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_819677f3" check ("canceled_at" is null or (isfinite("canceled_at") and "canceled_at" >= '1000-01-01 00:00:00.000000+00' and "canceled_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_96b66a32" check ("review_required_at" is null or (isfinite("review_required_at") and "review_required_at" >= '1000-01-01 00:00:00.000000+00' and "review_required_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_3a733ad1" check ("transfer_not_found_since" is null or (isfinite("transfer_not_found_since") and "transfer_not_found_since" >= '1000-01-01 00:00:00.000000+00' and "transfer_not_found_since" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_65c94311" check ("transfer_checked_at" is null or (isfinite("transfer_checked_at") and "transfer_checked_at" >= '1000-01-01 00:00:00.000000+00' and "transfer_checked_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_678fd905" check ("screened_at" is null or (isfinite("screened_at") and "screened_at" >= '1000-01-01 00:00:00.000000+00' and "screened_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_0d01b67c" check ("payer_removed_at" is null or (isfinite("payer_removed_at") and "payer_removed_at" >= '1000-01-01 00:00:00.000000+00' and "payer_removed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_d50eeb96" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_c9d793e7" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "refunds_payment_intent_idx" on "refunds" ("payment_intent_id");

create index "refunds_customer_idx" on "refunds" ("customer_id", "created_at");

create index "refunds_status_idx" on "refunds" ("status", "created_at");

create index "refunds_test_clock_idx" on "refunds" ("test_clock_id");

create index "refund_payer_retention_idx" on "refunds" ("payer_type", "payer_removed_at", "updated_at");

create unique index "refunds_idempotency_key_idx" on "refunds" ("idempotency_key") where "idempotency_key" is not null;

create unique index "refunds_reference_idx" on "refunds" ("reference") where "reference" is not null;

create unique index "refunds_provider_reference_key" on "refunds" ("provider", "provider_reference");

create unique index "refunds_in_flight_idx" on "refunds" ("payment_intent_id") where "status" in ('PENDING', 'PROCESSING');

create unique index "refunds_provider_receipt_idx" on "refunds" ("provider", "network", "provider_receipt") where "status" not in ('FAILED', 'CANCELED');

create table "payouts" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "amount" bigint not null,
  "from_balance" boolean not null default false,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "status" "payout_status" not null default 'PENDING',
  "provider" varchar(50) collate pg_catalog.ucs_basic not null,
  "recipient_identifier" varchar(20) collate pg_catalog.ucs_basic not null,
  "receiver_party_public_name" varchar(255) collate pg_catalog.ucs_basic,
  "originator_conversation_id" varchar(100) collate pg_catalog.ucs_basic not null,
  "conversation_id" varchar(100) collate pg_catalog.ucs_basic,
  "provider_reference" varchar(255) collate pg_catalog.ucs_basic,
  "send_status" "provider_request_status" not null default 'not_sent',
  "sent_at" timestamp(6) with time zone,
  "fee" bigint,
  "provider_metadata" jsonb,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic,
  "last_error" jsonb,
  "description" text collate pg_catalog.ucs_basic,
  "metadata" jsonb,
  "succeeded_at" timestamp(6) with time zone,
  "failed_at" timestamp(6) with time zone,
  "canceled_at" timestamp(6) with time zone,
  "test_clock_id" uuid,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "payouts_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "payouts_amount_check" check ("amount" > 0),
  constraint "payouts_fee_check" check (("fee" is null) OR ("fee" >= 0)),
  constraint "payouts_succeeded_at_check" check ((("status" = 'SUCCEEDED') != true) OR (("succeeded_at" is not null))),
  constraint "payouts_failed_at_check" check ((("status" = 'FAILED') != true) OR (("failed_at" is not null))),
  constraint "payouts_canceled_at_check" check ((("status" = 'CANCELED') != true) OR (("canceled_at" is not null))),
  constraint "senly_domain_094d6910" check ("sent_at" is null or (isfinite("sent_at") and "sent_at" >= '1000-01-01 00:00:00.000000+00' and "sent_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_3430bec9" check ("succeeded_at" is null or (isfinite("succeeded_at") and "succeeded_at" >= '1000-01-01 00:00:00.000000+00' and "succeeded_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_15701d3d" check ("failed_at" is null or (isfinite("failed_at") and "failed_at" >= '1000-01-01 00:00:00.000000+00' and "failed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_34c988d7" check ("canceled_at" is null or (isfinite("canceled_at") and "canceled_at" >= '1000-01-01 00:00:00.000000+00' and "canceled_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_9bdfff0a" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_3e651903" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "payouts_customer_idx" on "payouts" ("customer_id", "created_at");

create index "payouts_status_idx" on "payouts" ("status", "created_at");

create index "payouts_test_clock_idx" on "payouts" ("test_clock_id");

create unique index "payouts_idempotency_key_idx" on "payouts" ("idempotency_key") where "idempotency_key" is not null;

create unique index "payouts_originator_conversation_idx" on "payouts" ("originator_conversation_id");

create unique index "payouts_provider_reference_key" on "payouts" ("provider", "provider_reference");

create table "payout_limit_locks" (
  "currency" varchar(3) collate pg_catalog.ucs_basic not null primary key,
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "payout_limit_locks_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "senly_domain_030eaae7" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create table "ledger_entries" (
  "id" uuid not null primary key,
  "entry_group_id" uuid not null,
  "account" "ledger_account" not null,
  "direction" "ledger_direction" not null,
  "amount" bigint not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "source_type" varchar(50) collate pg_catalog.ucs_basic not null,
  "source_id" varchar(255) collate pg_catalog.ucs_basic not null,
  "transaction_id" uuid,
  "description" text collate pg_catalog.ucs_basic,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "effective_at" timestamp(6) with time zone,
  "provider" varchar(50) collate pg_catalog.ucs_basic,
  constraint "ledger_entries_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "ledger_entries_amount_check" check ("amount" > 0),
  constraint "ledger_entries_provider_check" check (("account" not in ('PROVIDER_CLEARING', 'PROVIDER_PAYOUT_FLOAT', 'PROVIDER_FEES')) OR ("provider" is not null)),
  constraint "senly_domain_20c046e3" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_65770e34" check ("effective_at" is null or (isfinite("effective_at") and "effective_at" >= '1000-01-01 00:00:00.000000+00' and "effective_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "ledger_entries_entry_group_idx" on "ledger_entries" ("entry_group_id");

create index "ledger_entries_account_idx" on "ledger_entries" ("account", "created_at");

create index "ledger_entries_source_idx" on "ledger_entries" ("source_type", "source_id");

create index "ledger_entries_currency_created_idx" on "ledger_entries" ("currency", "created_at");

create unique index "ledger_entries_source_clearing_idx" on "ledger_entries" ("source_type", "source_id") where "account" = 'PROVIDER_CLEARING';

create unique index "ledger_entries_source_b2c_utility_idx" on "ledger_entries" ("source_type", "source_id") where "account" = 'PROVIDER_PAYOUT_FLOAT';

create table "ledger_findings" (
  "id" uuid not null primary key,
  "finding_key" varchar(128) collate pg_catalog.ucs_basic not null,
  "invariant" varchar(64) collate pg_catalog.ucs_basic not null,
  "severity" varchar(16) collate pg_catalog.ucs_basic not null,
  "detail" text collate pg_catalog.ucs_basic not null,
  "evidence" jsonb not null,
  "detected_at" timestamp(6) with time zone not null default statement_timestamp(),
  "last_seen_at" timestamp(6) with time zone not null default statement_timestamp(),
  "resolved_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_d987c847" check ("detected_at" is null or (isfinite("detected_at") and "detected_at" >= '1000-01-01 00:00:00.000000+00' and "detected_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_0e2e4f99" check ("last_seen_at" is null or (isfinite("last_seen_at") and "last_seen_at" >= '1000-01-01 00:00:00.000000+00' and "last_seen_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_67231679" check ("resolved_at" is null or (isfinite("resolved_at") and "resolved_at" >= '1000-01-01 00:00:00.000000+00' and "resolved_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_c61009c7" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_b8f101ca" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "ledger_findings_resolved_at_idx" on "ledger_findings" ("resolved_at", "detected_at");

create unique index "ledger_findings_finding_key_idx" on "ledger_findings" ("finding_key");

create table "revenue_recognition_slices" (
  "id" uuid not null primary key,
  "invoice_id" uuid not null,
  "subscription_id" uuid,
  "recognize_at" timestamp(6) with time zone not null,
  "amount" bigint not null,
  "recognized_at" timestamp(6) with time zone,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "revenue_recognition_slices_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "revenue_recognition_slices_amount_check" check ("amount" >= 0),
  constraint "senly_domain_51d269cb" check ("recognize_at" is null or (isfinite("recognize_at") and "recognize_at" >= '1000-01-01 00:00:00.000000+00' and "recognize_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_37540e5d" check ("recognized_at" is null or (isfinite("recognized_at") and "recognized_at" >= '1000-01-01 00:00:00.000000+00' and "recognized_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_3da651d3" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "revenue_recognition_slices_due_idx" on "revenue_recognition_slices" ("recognized_at", "recognize_at");

create index "revenue_recognition_slices_invoice_idx" on "revenue_recognition_slices" ("invoice_id");

create index "revenue_recognition_slices_subscription_idx" on "revenue_recognition_slices" ("subscription_id");

create table "benefits" (
  "id" uuid not null primary key,
  "type" "benefit_type" not null,
  "name" varchar(255) collate pg_catalog.ucs_basic not null,
  "slug" varchar(255) collate pg_catalog.ucs_basic not null,
  "description" text collate pg_catalog.ucs_basic,
  "properties" jsonb not null default '{}'::jsonb,
  "active" boolean not null default true,
  "metadata" jsonb,
  "deleted" boolean not null default false,
  "deleted_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_5df51d52" check ("deleted_at" is null or (isfinite("deleted_at") and "deleted_at" >= '1000-01-01 00:00:00.000000+00' and "deleted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_0bc5d031" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_c9a61fc4" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "benefits_type_active_idx" on "benefits" ("type", "active");

create unique index "benefits_slug_idx" on "benefits" ("slug") where "deleted" = false;

create table "product_benefits" (
  "id" bigserial not null primary key,
  "product_id" uuid not null,
  "benefit_id" uuid not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_223e1a75" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "product_benefits_product_benefit_idx" on "product_benefits" ("product_id", "benefit_id");

create table "benefit_grants" (
  "id" uuid not null primary key,
  "benefit_id" uuid not null,
  "customer_id" uuid not null,
  "subscription_id" uuid,
  "payment_intent_id" uuid,
  "subscription_seat_id" uuid,
  "status" "benefit_grant_status" not null default 'PENDING',
  "granted_at" timestamp(6) with time zone,
  "revoked_at" timestamp(6) with time zone,
  "expires_at" timestamp(6) with time zone,
  "properties" jsonb not null default '{}'::jsonb,
  "error" text collate pg_catalog.ucs_basic,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "benefit_grants_granted_at_check" check ((("status" = 'GRANTED') != true) OR (("granted_at" is not null))),
  constraint "benefit_grants_revoked_at_check" check ((("status" = 'REVOKED') != true) OR (("revoked_at" is not null))),
  constraint "senly_domain_dbac7179" check ("granted_at" is null or (isfinite("granted_at") and "granted_at" >= '1000-01-01 00:00:00.000000+00' and "granted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_66021e32" check ("revoked_at" is null or (isfinite("revoked_at") and "revoked_at" >= '1000-01-01 00:00:00.000000+00' and "revoked_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_a304b78c" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_f8906178" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_b22920c1" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "benefit_grants_customer_status_idx" on "benefit_grants" ("customer_id", "status");

create index "benefit_grants_benefit_idx" on "benefit_grants" ("benefit_id");

create index "benefit_grants_subscription_idx" on "benefit_grants" ("subscription_id");

create index "benefit_grants_payment_intent_idx" on "benefit_grants" ("payment_intent_id");

create index "benefit_grants_expires_idx" on "benefit_grants" ("expires_at");

create index "benefit_grants_subscription_seat_idx" on "benefit_grants" ("subscription_seat_id");

create unique index "benefit_grants_subscription_scoped_idx" on "benefit_grants" ("benefit_id", "customer_id", "subscription_id") where ("subscription_id" is not null) AND ("subscription_seat_id" is null);

create unique index "benefit_grants_seat_scoped_idx" on "benefit_grants" ("benefit_id", "subscription_seat_id") where "subscription_seat_id" is not null;

create unique index "benefit_grants_payment_scoped_idx" on "benefit_grants" ("benefit_id", "customer_id", "payment_intent_id") where "subscription_id" is null;

create unique index "benefit_grants_manual_scoped_idx" on "benefit_grants" ("benefit_id", "customer_id") where ("subscription_id" is null) AND ("payment_intent_id" is null);

create table "license_keys" (
  "id" uuid not null primary key,
  "benefit_grant_id" uuid not null,
  "customer_id" uuid not null,
  "key" varchar(255) collate pg_catalog.ucs_basic not null,
  "display_key" varchar(64) collate pg_catalog.ucs_basic not null,
  "key_sealed" text collate pg_catalog.ucs_basic,
  "status" "license_key_status" not null default 'GRANTED',
  "limit_activations" integer,
  "usage" integer not null default 0,
  "limit_usage" integer,
  "validations" integer not null default 0,
  "last_validated_at" timestamp(6) with time zone,
  "expires_at" timestamp(6) with time zone,
  "metadata" jsonb,
  "revoked_by_grant" boolean not null default false,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "license_keys_limit_activations_check" check (("limit_activations" is null) OR ("limit_activations" > 0)),
  constraint "license_keys_usage_check" check ("usage" >= 0),
  constraint "license_keys_limit_usage_check" check (("limit_usage" is null) OR ("limit_usage" > 0)),
  constraint "license_keys_validations_check" check ("validations" >= 0),
  constraint "senly_domain_877209c8" check ("last_validated_at" is null or (isfinite("last_validated_at") and "last_validated_at" >= '1000-01-01 00:00:00.000000+00' and "last_validated_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_be4125fd" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_40ca0f05" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_db115f40" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "license_keys_customer_idx" on "license_keys" ("customer_id");

create index "license_keys_benefit_grant_idx" on "license_keys" ("benefit_grant_id");

create unique index "license_keys_key_idx" on "license_keys" ("key");

create table "license_key_activations" (
  "id" uuid not null primary key,
  "license_key_id" uuid not null,
  "label" varchar(255) collate pg_catalog.ucs_basic not null,
  "conditions" jsonb not null default '{}'::jsonb,
  "meta" jsonb not null default '{}'::jsonb,
  "deleted" boolean not null default false,
  "deleted_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_468c1d37" check ("deleted_at" is null or (isfinite("deleted_at") and "deleted_at" >= '1000-01-01 00:00:00.000000+00' and "deleted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_6b9a55ac" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_4fc3290d" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "license_key_activations_license_key_idx" on "license_key_activations" ("license_key_id");

create unique index "license_key_activations_label_idx" on "license_key_activations" ("license_key_id", "label") where "deleted" = false;

create table "customer_meter_credits" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "meter_id" uuid not null,
  "amount" bigint not null,
  "balance_sequence" bigint not null default 0,
  "benefit_grant_id" uuid,
  "description" text collate pg_catalog.ucs_basic,
  "expires_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "customer_meter_credits_amount_check" check ("amount" > 0),
  constraint "senly_domain_f100c8d4" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_747bd200" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "customer_meter_credits_customer_meter_idx" on "customer_meter_credits" ("customer_id", "meter_id");

create index "customer_meter_credits_benefit_grant_idx" on "customer_meter_credits" ("benefit_grant_id");

create table "customer_meter_credit_balances" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "meter_id" uuid not null,
  "available" bigint not null default 0,
  "sequence" bigint not null default 0,
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "customer_meter_credit_balances_available_check" check ("available" >= 0),
  constraint "senly_domain_65138c26" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "customer_meter_credit_balances_meter_idx" on "customer_meter_credit_balances" ("meter_id");

create unique index "customer_meter_credit_balances_customer_meter_idx" on "customer_meter_credit_balances" ("customer_id", "meter_id");

create table "customer_meter_credit_consumptions" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "meter_id" uuid not null,
  "invoice_id" uuid not null,
  "amount" bigint not null,
  "balance_sequence" bigint not null default 0,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "customer_meter_credit_consumptions_amount_check" check ("amount" > 0),
  constraint "senly_domain_9a0ee174" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "customer_meter_credit_consumptions_customer_meter_idx" on "customer_meter_credit_consumptions" ("customer_id", "meter_id", "created_at");

create index "customer_meter_credit_consumptions_invoice_idx" on "customer_meter_credit_consumptions" ("invoice_id");

create unique index "customer_meter_credit_consumptions_idempotency_idx" on "customer_meter_credit_consumptions" ("idempotency_key");

create table "customer_meter_credit_adjustments" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "meter_id" uuid not null,
  "customer_meter_credit_id" uuid not null,
  "amount" bigint not null,
  "balance_sequence" bigint not null,
  "reason" varchar(50) collate pg_catalog.ucs_basic not null,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "customer_meter_credit_adjustments_amount_check" check ("amount" != 0),
  constraint "customer_meter_credit_adjustments_reason_check" check (("reason" = 'benefit_grant_revoked') OR ("reason" = 'benefit_grant_restored') OR ("reason" = 'invoice_voided') OR ("reason" = 'credit_expired')),
  constraint "senly_domain_2b4cc690" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "customer_meter_credit_adjustments_customer_meter_idx" on "customer_meter_credit_adjustments" ("customer_id", "meter_id", "created_at");

create index "customer_meter_credit_adjustments_credit_idx" on "customer_meter_credit_adjustments" ("customer_meter_credit_id");

create unique index "customer_meter_credit_adjustments_idempotency_idx" on "customer_meter_credit_adjustments" ("idempotency_key");

create table "customer_meter_credit_allocations" (
  "id" uuid not null primary key,
  "consumption_id" uuid not null,
  "customer_meter_credit_id" uuid not null,
  "customer_id" uuid not null,
  "meter_id" uuid not null,
  "amount" bigint not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "customer_meter_credit_allocations_amount_check" check ("amount" > 0),
  constraint "senly_domain_56e86f8d" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "customer_meter_credit_allocations_credit_idx" on "customer_meter_credit_allocations" ("customer_meter_credit_id");

create unique index "customer_meter_credit_allocations_consumption_credit_idx" on "customer_meter_credit_allocations" ("consumption_id", "customer_meter_credit_id");

create table "customer_meter_credit_remainders" (
  "id" uuid not null primary key,
  "customer_meter_credit_id" uuid not null,
  "customer_id" uuid not null,
  "meter_id" uuid not null,
  "test_clock_id" uuid,
  "remaining" bigint not null default 0,
  "revoked" bigint not null default 0,
  "restores" integer not null default 0,
  "balance_sequence" bigint not null,
  "expires_at" timestamp(6) with time zone,
  "expiry_due_at" timestamp(6) with time zone,
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "customer_meter_credit_remainders_remaining_check" check ("remaining" >= 0),
  constraint "customer_meter_credit_remainders_revoked_check" check ("revoked" >= 0),
  constraint "customer_meter_credit_remainders_restores_check" check ("restores" >= 0),
  constraint "senly_domain_a9b355a4" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_fc83399a" check ("expiry_due_at" is null or (isfinite("expiry_due_at") and "expiry_due_at" >= '1000-01-01 00:00:00.000000+00' and "expiry_due_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_f1a8d359" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "customer_meter_credit_remainders_customer_meter_idx" on "customer_meter_credit_remainders" ("customer_id", "meter_id", "remaining");

create index "customer_meter_credit_remainders_expiry_due_idx" on "customer_meter_credit_remainders" ("test_clock_id", "expiry_due_at");

create unique index "customer_meter_credit_remainders_credit_idx" on "customer_meter_credit_remainders" ("customer_meter_credit_id");

create table "subscription_seats" (
  "id" uuid not null primary key,
  "subscription_item_id" uuid not null,
  "external_seat_id" varchar(255) collate pg_catalog.ucs_basic not null,
  "customer_id" uuid,
  "status" "seat_status" not null default 'ASSIGNED',
  "assigned_at" timestamp(6) with time zone not null default statement_timestamp(),
  "revoked_at" timestamp(6) with time zone,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "subscription_seats_revoked_at_check" check ((("status" = 'REVOKED') != true) OR (("revoked_at" is not null))),
  constraint "senly_domain_37560a57" check ("assigned_at" is null or (isfinite("assigned_at") and "assigned_at" >= '1000-01-01 00:00:00.000000+00' and "assigned_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_b8c7757f" check ("revoked_at" is null or (isfinite("revoked_at") and "revoked_at" >= '1000-01-01 00:00:00.000000+00' and "revoked_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_98804961" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_8f1922d4" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "subscription_seats_item_status_idx" on "subscription_seats" ("subscription_item_id", "status");

create index "subscription_seats_customer_idx" on "subscription_seats" ("customer_id");

create unique index "subscription_seats_assigned_idx" on "subscription_seats" ("subscription_item_id", "external_seat_id") where "status" = 'ASSIGNED';

create unique index "subscription_seats_assigned_customer_idx" on "subscription_seats" ("subscription_item_id", "customer_id") where ("status" = 'ASSIGNED') AND ("customer_id" is not null);

create table "benefit_fulfillments" (
  "id" uuid not null primary key,
  "benefit_grant_id" uuid not null,
  "provider" "benefit_fulfillment_provider" not null,
  "status" "benefit_fulfillment_status" not null default 'PENDING',
  "external_ref" text collate pg_catalog.ucs_basic,
  "attempts" integer not null default 0,
  "last_error" text collate pg_catalog.ucs_basic,
  "delivered_at" timestamp(6) with time zone,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "benefit_fulfillments_attempts_check" check ("attempts" >= 0),
  constraint "benefit_fulfillments_delivered_at_check" check ((("status" = 'DELIVERED') != true) OR (("delivered_at" is not null))),
  constraint "senly_domain_c8c8bc84" check ("delivered_at" is null or (isfinite("delivered_at") and "delivered_at" >= '1000-01-01 00:00:00.000000+00' and "delivered_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_43fd1204" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_7c4b82c5" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "benefit_fulfillments_grant_idx" on "benefit_fulfillments" ("benefit_grant_id");

create index "benefit_fulfillments_status_idx" on "benefit_fulfillments" ("status");

create unique index "benefit_fulfillments_grant_provider_idx" on "benefit_fulfillments" ("benefit_grant_id", "provider");

create table "benefit_oauth_links" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "provider" "benefit_oauth_provider" not null,
  "external_id" varchar(255) collate pg_catalog.ucs_basic not null,
  "external_username" varchar(255) collate pg_catalog.ucs_basic,
  "access_token" text collate pg_catalog.ucs_basic,
  "refresh_token" text collate pg_catalog.ucs_basic,
  "scopes" text collate pg_catalog.ucs_basic,
  "expires_at" timestamp(6) with time zone,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_b4b87364" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_891ea790" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_7feb0a19" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "benefit_oauth_links_customer_idx" on "benefit_oauth_links" ("customer_id");

create unique index "benefit_oauth_links_customer_provider_idx" on "benefit_oauth_links" ("customer_id", "provider");

create table "benefit_files" (
  "id" uuid not null primary key,
  "benefit_id" uuid not null,
  "storage_key" varchar(500) collate pg_catalog.ucs_basic not null,
  "filename" varchar(512) collate pg_catalog.ucs_basic not null,
  "size" bigint not null,
  "content_type" varchar(255) collate pg_catalog.ucs_basic,
  "checksum" varchar(128) collate pg_catalog.ucs_basic,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "benefit_files_size_check" check ("size" >= 0),
  constraint "senly_domain_e384874e" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_cbc272ff" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "benefit_files_benefit_idx" on "benefit_files" ("benefit_id");

create unique index "benefit_files_benefit_storage_key_idx" on "benefit_files" ("benefit_id", "storage_key");

create table "test_clocks" (
  "id" uuid not null primary key,
  "name" text collate pg_catalog.ucs_basic not null,
  "frozen_time" timestamp(6) with time zone not null,
  "status" "test_clock_status" not null default 'READY',
  "advance_target" timestamp(6) with time zone,
  "failure" jsonb,
  "outcome_queue" jsonb not null,
  "simulated_results" jsonb not null,
  "deleted_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "test_clocks_advance_target_check" check ((("status" = 'ADVANCING') != true) OR (("advance_target" is not null))),
  constraint "test_clocks_failure_check" check ((("status" = 'FAILED') != true) OR (("failure" is not null))),
  constraint "senly_domain_b958ead1" check ("frozen_time" is null or (isfinite("frozen_time") and "frozen_time" >= '1000-01-01 00:00:00.000000+00' and "frozen_time" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_33ded377" check ("advance_target" is null or (isfinite("advance_target") and "advance_target" >= '1000-01-01 00:00:00.000000+00' and "advance_target" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_7cd360a6" check ("deleted_at" is null or (isfinite("deleted_at") and "deleted_at" >= '1000-01-01 00:00:00.000000+00' and "deleted_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_4ce7a36d" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_d728dae8" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create table "provider_callbacks" (
  "id" uuid not null primary key,
  "provider" varchar(50) collate pg_catalog.ucs_basic not null,
  "route" varchar(255) collate pg_catalog.ucs_basic not null,
  "kind" varchar(50) collate pg_catalog.ucs_basic not null default 'unknown',
  "source_ip" varchar(64) collate pg_catalog.ucs_basic,
  "headers" jsonb not null,
  "token_present" boolean not null default false,
  "body" jsonb,
  "body_bytes" integer not null default 0,
  "body_sha256" varchar(64) collate pg_catalog.ucs_basic,
  "body_truncated" boolean not null default false,
  "http_status" integer,
  "response_body" jsonb,
  "outcome" "provider_callback_outcome" not null default 'received',
  "outcome_code" varchar(100) collate pg_catalog.ucs_basic,
  "provider_code" varchar(20) collate pg_catalog.ucs_basic,
  "provider_reference" varchar(255) collate pg_catalog.ucs_basic,
  "receipt_number" varchar(64) collate pg_catalog.ucs_basic,
  "amount" bigint,
  "payment_intent_id" uuid,
  "refund_id" uuid,
  "payment_receipt_id" uuid,
  "provider_event_record_id" uuid,
  "duration_ms" integer,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "processed_at" timestamp(6) with time zone,
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "provider_callbacks_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "provider_callbacks_body_bytes_check" check ("body_bytes" >= 0),
  constraint "senly_domain_951b0c77" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_e6014eab" check ("processed_at" is null or (isfinite("processed_at") and "processed_at" >= '1000-01-01 00:00:00.000000+00' and "processed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_f80a1f1a" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "provider_callbacks_created_at_idx" on "provider_callbacks" ("created_at");

create index "provider_callbacks_outcome_idx" on "provider_callbacks" ("outcome", "created_at");

create index "provider_callbacks_provider_reference_idx" on "provider_callbacks" ("provider_reference");

create index "provider_callbacks_payment_intent_idx" on "provider_callbacks" ("payment_intent_id");

create index "provider_callbacks_receipt_number_idx" on "provider_callbacks" ("receipt_number");

create index "provider_callbacks_payment_receipt_idx" on "provider_callbacks" ("payment_receipt_id");

create index "provider_callbacks_refund_idx" on "provider_callbacks" ("refund_id");

create index "provider_callbacks_event_record_idx" on "provider_callbacks" ("provider_event_record_id");

create table "entitlement_overrides" (
  "id" uuid not null primary key,
  "subscription_id" uuid not null,
  "customer_id" uuid not null,
  "entitlement_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "limit_value" integer not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "entitlement_overrides_limit_value_check" check ("limit_value" >= 0),
  constraint "senly_domain_caafab54" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_e27cc035" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "entitlement_overrides_customer_idx" on "entitlement_overrides" ("customer_id");

create unique index "entitlement_overrides_subscription_key_idx" on "entitlement_overrides" ("subscription_id", "entitlement_key");

create table "portal_sessions" (
  "id" uuid not null primary key,
  "kind" "portal_session_kind" not null,
  "customer_id" uuid not null,
  "expires_at" timestamp(6) with time zone not null,
  "revoked_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_1fff730d" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_e97bee2b" check ("revoked_at" is null or (isfinite("revoked_at") and "revoked_at" >= '1000-01-01 00:00:00.000000+00' and "revoked_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_8451cb15" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_bdcc0730" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "portal_sessions_customer_idx" on "portal_sessions" ("customer_id", "kind", "created_at");

create table "usage_alerts" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "meter_id" uuid,
  "subscription_item_id" uuid,
  "usage_limit" integer,
  "thresholds" jsonb not null default '[]'::jsonb,
  "channels" jsonb not null default '[]'::jsonb,
  "stop_at_limit" boolean not null default false,
  "metadata" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "usage_alerts_usage_limit_check" check (("usage_limit" is null) OR ("usage_limit" > 0)),
  constraint "usage_alerts_stop_at_limit_check" check (("stop_at_limit" = false) OR ("usage_limit" is not null)),
  constraint "usage_alerts_scope_check" check (("meter_id" is not null) OR ("subscription_item_id" is not null)),
  constraint "senly_domain_2e4516d8" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_795a3621" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "usage_alerts_customer_meter_idx" on "usage_alerts" ("customer_id", "meter_id");

create index "usage_alerts_subscription_item_idx" on "usage_alerts" ("subscription_item_id");

create table "payment_links" (
  "id" uuid not null primary key,
  "public_token" varchar(255) collate pg_catalog.ucs_basic not null,
  "mode" "checkout_session" not null,
  "active" boolean not null default true,
  "line_items" jsonb not null,
  "success_url" varchar(2048) collate pg_catalog.ucs_basic not null,
  "cancel_url" varchar(2048) collate pg_catalog.ucs_basic not null,
  "checkout_base_url" varchar(2048) collate pg_catalog.ucs_basic not null,
  "checkout_path" varchar(2048) collate pg_catalog.ucs_basic,
  "url" varchar(2048) collate pg_catalog.ucs_basic not null,
  "allow_promotion_codes" boolean not null default false,
  "trial_period_days" integer,
  "purchase_limit" integer,
  "ends_at" timestamp(6) with time zone,
  "metadata" jsonb,
  "test_clock_id" uuid,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "payment_links_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "senly_domain_efef94e3" check ("ends_at" is null or (isfinite("ends_at") and "ends_at" >= '1000-01-01 00:00:00.000000+00' and "ends_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_ac82bf3f" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_37140c22" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "payment_links_active_idx" on "payment_links" ("active");

create unique index "payment_links_public_token_idx" on "payment_links" ("public_token");

create table "credit_notes" (
  "id" uuid not null primary key,
  "number" varchar(32) collate pg_catalog.ucs_basic not null,
  "invoice_id" uuid not null,
  "customer_id" uuid not null,
  "status" "credit_note_status" not null default 'ISSUED',
  "outcome" "credit_note_outcome" not null,
  "reason" "credit_note_reason" not null default 'OTHER',
  "amount" bigint not null,
  "tax" bigint not null default 0,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "lines" jsonb,
  "refund_id" uuid,
  "memo" text collate pg_catalog.ucs_basic,
  "metadata" jsonb,
  "voided_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "credit_notes_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "credit_notes_amount_check" check ("amount" > 0),
  constraint "credit_notes_tax_non_negative_check" check ("tax" >= 0),
  constraint "senly_domain_da82160d" check ("voided_at" is null or (isfinite("voided_at") and "voided_at" >= '1000-01-01 00:00:00.000000+00' and "voided_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_d269f2e8" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_2b23bf11" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "credit_notes_invoice_idx" on "credit_notes" ("invoice_id", "created_at");

create index "credit_notes_customer_idx" on "credit_notes" ("customer_id", "created_at");

create index "credit_notes_created_at_idx" on "credit_notes" ("created_at");

create index "credit_notes_voided_at_idx" on "credit_notes" ("voided_at");

create unique index "credit_notes_number_idx" on "credit_notes" ("number");

create unique index "credit_notes_refund_idx" on "credit_notes" ("refund_id") where "refund_id" is not null;

create table "limit_usage_counters" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "counter_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "used" integer not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "limit_usage_counters_used_check" check ("used" >= 0),
  constraint "senly_domain_6b991356" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_85fceaa7" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "limit_usage_counters_customer_key_idx" on "limit_usage_counters" ("customer_id", "counter_key");

create table "limit_usage_changes" (
  "id" uuid not null primary key,
  "customer_id" uuid not null,
  "counter_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "operation" "limit_usage_operation" not null,
  "amount" integer not null,
  "used_after" integer not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "limit_usage_changes_used_after_check" check ("used_after" >= 0),
  constraint "senly_domain_aaab18d0" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "limit_usage_changes_customer_idempotency_idx" on "limit_usage_changes" ("customer_id", "idempotency_key");

create table "plugin_hook_deliveries" (
  "id" uuid not null primary key,
  "event_id" uuid not null,
  "plugin_id" varchar(255) collate pg_catalog.ucs_basic not null,
  "hook" varchar(64) collate pg_catalog.ucs_basic not null,
  "status" "plugin_hook_delivery_status" not null default 'pending',
  "claimed_at" timestamp(6) with time zone,
  "completed_at" timestamp(6) with time zone,
  "error" text collate pg_catalog.ucs_basic,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_cdecbbaa" check ("claimed_at" is null or (isfinite("claimed_at") and "claimed_at" >= '1000-01-01 00:00:00.000000+00' and "claimed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_47c3c9ee" check ("completed_at" is null or (isfinite("completed_at") and "completed_at" >= '1000-01-01 00:00:00.000000+00' and "completed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_d4df9add" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_37551038" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "plugin_hook_deliveries_status_idx" on "plugin_hook_deliveries" ("status", "created_at");

create unique index "plugin_hook_deliveries_event_plugin_idx" on "plugin_hook_deliveries" ("event_id", "plugin_id");

create table "payment_attempts" (
  "id" uuid not null primary key,
  "payment_intent_id" uuid not null,
  "provider" varchar(64) collate pg_catalog.ucs_basic not null,
  "network" varchar(64) collate pg_catalog.ucs_basic not null,
  "account" varchar(128) collate pg_catalog.ucs_basic not null,
  "flow" "payment_attempt_flow" not null,
  "status" "payment_attempt_status" not null default 'STARTED',
  "reference" varchar(255) collate pg_catalog.ucs_basic,
  "provider_reference" varchar(255) collate pg_catalog.ucs_basic,
  "link_reference" varchar(255) collate pg_catalog.ucs_basic,
  "payer_type" varchar(32) collate pg_catalog.ucs_basic,
  "payer_identifier" varchar(255) collate pg_catalog.ucs_basic,
  "payer_hash" varchar(64) collate pg_catalog.ucs_basic,
  "claimed_payer" varchar(255) collate pg_catalog.ucs_basic,
  "payer_removed_at" timestamp(6) with time zone,
  "amount" bigint not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "asset_id" varchar(128) collate pg_catalog.ucs_basic not null,
  "asset_symbol" varchar(32) collate pg_catalog.ucs_basic not null,
  "asset_decimals" integer not null,
  "asset_unit" varchar(3) collate pg_catalog.ucs_basic not null,
  "asset_amount" decimal(38, 0) not null,
  "asset_offset" decimal(38, 0) not null default '0',
  "asset_amount_received" decimal(38, 0) not null default '0',
  "next_action" jsonb,
  "last_error" jsonb,
  "raw" jsonb,
  "receipt_id" uuid,
  "hint_reference" varchar(255) collate pg_catalog.ucs_basic,
  "hint_key" varchar(255) collate pg_catalog.ucs_basic,
  "hint_checked_at" timestamp(6) with time zone,
  "dunning_attempt" integer,
  "sent_at" timestamp(6) with time zone,
  "checked_at" timestamp(6) with time zone,
  "reconciliation_required_at" timestamp(6) with time zone,
  "expires_at" timestamp(6) with time zone,
  "watch_until" timestamp(6) with time zone,
  "next_check_at" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "payment_attempt_asset_unit_check" check ("asset_unit" = "currency"),
  constraint "payment_attempt_currency_format_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "payment_attempt_asset_unit_format_check" check ("asset_unit" ~ '^[A-Z]{3}$'),
  constraint "payment_attempt_dunning_attempt_check" check ("dunning_attempt" > 0),
  constraint "senly_domain_1433a574" check ("payer_removed_at" is null or (isfinite("payer_removed_at") and "payer_removed_at" >= '1000-01-01 00:00:00.000000+00' and "payer_removed_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_d18870ab" check ("hint_checked_at" is null or (isfinite("hint_checked_at") and "hint_checked_at" >= '1000-01-01 00:00:00.000000+00' and "hint_checked_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_c2cead74" check ("sent_at" is null or (isfinite("sent_at") and "sent_at" >= '1000-01-01 00:00:00.000000+00' and "sent_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_a04ef249" check ("checked_at" is null or (isfinite("checked_at") and "checked_at" >= '1000-01-01 00:00:00.000000+00' and "checked_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_53203427" check ("reconciliation_required_at" is null or (isfinite("reconciliation_required_at") and "reconciliation_required_at" >= '1000-01-01 00:00:00.000000+00' and "reconciliation_required_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_8df2133a" check ("expires_at" is null or (isfinite("expires_at") and "expires_at" >= '1000-01-01 00:00:00.000000+00' and "expires_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_686cc0a2" check ("watch_until" is null or (isfinite("watch_until") and "watch_until" >= '1000-01-01 00:00:00.000000+00' and "watch_until" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_1318f4bc" check ("next_check_at" is null or (isfinite("next_check_at") and "next_check_at" >= '1000-01-01 00:00:00.000000+00' and "next_check_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_f32333ee" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_d2ccaf9f" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "payment_attempt_intent_idx" on "payment_attempts" ("payment_intent_id", "created_at");

create index "payment_attempt_provider_created_at_idx" on "payment_attempts" ("provider", "created_at");

create index "payment_attempt_payer_retention_idx" on "payment_attempts" ("payer_type", "payer_removed_at", "updated_at");

create index "payment_attempt_payer_created_idx" on "payment_attempts" ("payer_identifier", "payer_type", "created_at");

create index "payment_attempt_hint_key_idx" on "payment_attempts" ("provider", "network", "hint_key");

create unique index "payment_attempt_provider_reference_idx" on "payment_attempts" ("provider", "provider_reference") where "provider_reference" is not null;

create unique index "payment_attempt_live_idx" on "payment_attempts" ("payment_intent_id") where "status" in ('STARTED', 'PENDING', 'OUTCOME_UNKNOWN');

create unique index "payment_attempt_succeeded_idx" on "payment_attempts" ("payment_intent_id") where "status" = 'SUCCEEDED';

create table "payment_reservation_groups" (
  "id" uuid not null unique,
  "provider" varchar(64) collate pg_catalog.ucs_basic not null,
  "network" varchar(64) collate pg_catalog.ucs_basic not null,
  "account" varchar(128) collate pg_catalog.ucs_basic not null,
  "asset_id" varchar(128) collate pg_catalog.ucs_basic not null,
  "step_amount" decimal(38, 0) not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  primary key ("provider", "network", "account", "asset_id", "step_amount"),
  constraint "senly_domain_8e08af3d" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create table "payment_attempt_match_keys" (
  "id" uuid not null primary key,
  "attempt_id" uuid not null,
  "provider" varchar(64) collate pg_catalog.ucs_basic not null,
  "network" varchar(64) collate pg_catalog.ucs_basic not null,
  "match_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "group_id" uuid,
  "offset" decimal(38, 0),
  "active" boolean not null default true,
  "reserved" boolean not null default true,
  "released_at" timestamp(6) with time zone,
  "quarantine_until" timestamp(6) with time zone,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "payment_attempt_match_key_active_check" check (("active" = false) OR ("reserved" = true)),
  constraint "payment_attempt_match_key_group_offset_check" check ((("group_id" is null) AND ("offset" is null)) OR (("group_id" is not null) AND ("offset" is not null))),
  constraint "senly_domain_f991585d" check ("released_at" is null or (isfinite("released_at") and "released_at" >= '1000-01-01 00:00:00.000000+00' and "released_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_1fb0e117" check ("quarantine_until" is null or (isfinite("quarantine_until") and "quarantine_until" >= '1000-01-01 00:00:00.000000+00' and "quarantine_until" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_00fffc48" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_7c2be171" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "payment_attempt_match_key_attempt_idx" on "payment_attempt_match_keys" ("attempt_id");

create index "payment_attempt_match_key_group_idx" on "payment_attempt_match_keys" ("group_id", "reserved");

create unique index "payment_attempt_match_key_reserved_idx" on "payment_attempt_match_keys" ("provider", "network", "match_key") where "reserved" = true;

create table "payment_instance_state" (
  "singleton" boolean not null default true primary key,
  "mode" "payment_instance_mode" not null,
  "set_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "payment_instance_state_singleton_check" check ("singleton" = true),
  constraint "senly_domain_b00ce14b" check ("set_at" is null or (isfinite("set_at") and "set_at" >= '1000-01-01 00:00:00.000000+00' and "set_at" <= '9999-12-31 23:59:59.499999+00'))
);

create table "provider_network_accounts" (
  "provider" varchar(64) collate pg_catalog.ucs_basic not null,
  "network" varchar(64) collate pg_catalog.ucs_basic not null,
  "account" varchar(128) collate pg_catalog.ucs_basic not null,
  "accepted_at" timestamp(6) with time zone not null default statement_timestamp(),
  "accepted_by" varchar(64) collate pg_catalog.ucs_basic,
  primary key ("provider", "network"),
  constraint "senly_domain_6c08a3e3" check ("accepted_at" is null or (isfinite("accepted_at") and "accepted_at" >= '1000-01-01 00:00:00.000000+00' and "accepted_at" <= '9999-12-31 23:59:59.499999+00'))
);

create table "provider_watch_cursors" (
  "id" uuid not null primary key,
  "provider" varchar(64) collate pg_catalog.ucs_basic not null,
  "network" varchar(64) collate pg_catalog.ucs_basic not null,
  "account" varchar(128) collate pg_catalog.ucs_basic not null,
  "stream" varchar(64) collate pg_catalog.ucs_basic not null,
  "status" "provider_watch_cursor_status" not null default 'ACTIVE',
  "position_order" decimal(38, 0) not null,
  "position_token" text collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_b783f4f2" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_58bef88b" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "provider_watch_cursor_stream_idx" on "provider_watch_cursors" ("provider", "network", "account", "stream");

create table "reporting_values" (
  "id" uuid not null primary key,
  "object_type" "reporting_object_type" not null,
  "object_id" uuid not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "amount" bigint not null,
  "rate" varchar(64) collate pg_catalog.ucs_basic not null,
  "source" varchar(255) collate pg_catalog.ucs_basic not null,
  "date" varchar(64) collate pg_catalog.ucs_basic not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "reporting_values_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "senly_domain_694f4a9e" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_226f28af" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "reporting_values_object_idx" on "reporting_values" ("object_type", "object_id");

create table "discount_currency_options" (
  "id" uuid not null primary key,
  "discount_id" uuid not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "amount_off" bigint,
  "minimum_amount" bigint not null default 0,
  "maximum_discount_amount" bigint not null default 0,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "discount_currency_options_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "discount_currency_options_amount_off_check" check (("amount_off" is null) OR ("amount_off" > 0)),
  constraint "discount_currency_options_minimum_amount_check" check ("minimum_amount" >= 0),
  constraint "discount_currency_options_maximum_discount_amount_check" check ("maximum_discount_amount" >= 0),
  constraint "senly_domain_cc452959" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_aae3028c" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "discount_currency_options_discount_currency_idx" on "discount_currency_options" ("discount_id", "currency");

create table "price_currency_options" (
  "id" uuid not null primary key,
  "price_id" uuid not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "unit_amount" bigint,
  "billing_threshold_amount_gte" bigint,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "price_currency_options_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "price_currency_options_unit_amount_check" check (("unit_amount" is null) OR ("unit_amount" >= 0)),
  constraint "price_currency_options_billing_threshold_check" check (("billing_threshold_amount_gte" is null) OR ("billing_threshold_amount_gte" > 0)),
  constraint "senly_domain_2bb1d8dd" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_8e274e38" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "price_currency_options_price_currency_idx" on "price_currency_options" ("price_id", "currency");

create table "price_tier_currency_options" (
  "id" uuid not null primary key,
  "price_tier_id" bigint not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "unit_amount" bigint not null,
  "flat_amount" bigint not null default 0,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "price_tier_currency_options_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "price_tier_currency_options_unit_amount_check" check ("unit_amount" >= 0),
  constraint "price_tier_currency_options_flat_amount_check" check ("flat_amount" >= 0),
  constraint "senly_domain_16934284" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_4ee1b345" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create unique index "price_tier_currency_options_tier_currency_idx" on "price_tier_currency_options" ("price_tier_id", "currency");

create table "operator_approvals" (
  "id" uuid not null primary key,
  "action" varchar(64) collate pg_catalog.ucs_basic not null,
  "object_type" varchar(64) collate pg_catalog.ucs_basic not null,
  "object_id" varchar(128) collate pg_catalog.ucs_basic not null,
  "reasons" jsonb not null,
  "payload" jsonb not null,
  "amount" bigint,
  "currency" varchar(3) collate pg_catalog.ucs_basic,
  "status" "operator_approval_status" not null default 'pending',
  "approval_kind" "operator_approval_kind",
  "requested_by" varchar(64) collate pg_catalog.ucs_basic not null,
  "requested_at" timestamp(6) with time zone not null default statement_timestamp(),
  "self_approve_after" timestamp(6) with time zone not null,
  "decided_by" varchar(64) collate pg_catalog.ucs_basic,
  "decided_at" timestamp(6) with time zone,
  "result" jsonb,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "operator_approvals_currency_check" check (("currency" is null) OR ("currency" ~ '^[A-Z]{3}$')),
  constraint "operator_approvals_approved_fields_check" check (("status" != 'approved') OR (("approval_kind" is not null) AND ("decided_by" is not null) AND ("decided_at" is not null))),
  constraint "senly_domain_0802e474" check ("requested_at" is null or (isfinite("requested_at") and "requested_at" >= '1000-01-01 00:00:00.000000+00' and "requested_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_d289b40d" check ("self_approve_after" is null or (isfinite("self_approve_after") and "self_approve_after" >= '1000-01-01 00:00:00.000000+00' and "self_approve_after" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_1e8cd7a0" check ("decided_at" is null or (isfinite("decided_at") and "decided_at" >= '1000-01-01 00:00:00.000000+00' and "decided_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_b32ba8fc" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_9305ec7d" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "operator_approvals_status_requested_at_idx" on "operator_approvals" ("status", "requested_at");

create index "operator_approvals_object_idx" on "operator_approvals" ("object_type", "object_id", "status");

create table "provider_network_health" (
  "provider" varchar(64) collate pg_catalog.ucs_basic not null,
  "network" varchar(64) collate pg_catalog.ucs_basic not null,
  "status" varchar(16) collate pg_catalog.ucs_basic not null,
  "code" varchar(128) collate pg_catalog.ucs_basic,
  "hold_settlement" boolean not null default false,
  "checked_at" timestamp(6) with time zone not null,
  "healthy_since" timestamp(6) with time zone,
  "outage_started_at" timestamp(6) with time zone,
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  primary key ("provider", "network"),
  constraint "provider_network_health_status_check" check ("status" in ('healthy', 'unhealthy')),
  constraint "senly_domain_1df31d55" check ("checked_at" is null or (isfinite("checked_at") and "checked_at" >= '1000-01-01 00:00:00.000000+00' and "checked_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_c6a3f3aa" check ("healthy_since" is null or (isfinite("healthy_since") and "healthy_since" >= '1000-01-01 00:00:00.000000+00' and "healthy_since" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_5bdbd27d" check ("outage_started_at" is null or (isfinite("outage_started_at") and "outage_started_at" >= '1000-01-01 00:00:00.000000+00' and "outage_started_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_1777ec0b" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create table "sequences" (
  "scope" varchar(64) collate pg_catalog.ucs_basic not null,
  "key" varchar(255) collate pg_catalog.ucs_basic not null,
  "last_value" integer not null default 0,
  primary key ("scope", "key"),
  constraint "sequences_last_value_check" check ("last_value" >= 0)
);

create table "vat_bad_debt_reliefs" (
  "id" uuid not null primary key,
  "invoice_id" uuid not null,
  "currency" varchar(3) collate pg_catalog.ucs_basic not null,
  "amount" bigint not null,
  "actor" varchar(255) collate pg_catalog.ucs_basic not null,
  "note" text collate pg_catalog.ucs_basic not null,
  "idempotency_key" varchar(255) collate pg_catalog.ucs_basic not null,
  "recorded_at" timestamp(6) with time zone not null,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "vat_bad_debt_reliefs_amount_check" check ("amount" > 0),
  constraint "vat_bad_debt_reliefs_currency_check" check ("currency" ~ '^[A-Z]{3}$'),
  constraint "senly_domain_d232fa23" check ("recorded_at" is null or (isfinite("recorded_at") and "recorded_at" >= '1000-01-01 00:00:00.000000+00' and "recorded_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_8fafb935" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "vat_bad_debt_reliefs_invoice_idx" on "vat_bad_debt_reliefs" ("invoice_id");

create unique index "vat_bad_debt_reliefs_idempotency_key_idx" on "vat_bad_debt_reliefs" ("idempotency_key");

create table "x402_payments" (
  "id" uuid not null primary key,
  "payment_intent_id" uuid not null,
  "attempt_id" uuid not null,
  "network" varchar(64) collate pg_catalog.ucs_basic not null,
  "asset_id" varchar(128) collate pg_catalog.ucs_basic not null,
  "payer" varchar(128) collate pg_catalog.ucs_basic not null,
  "nonce" varchar(66) collate pg_catalog.ucs_basic not null,
  "resource_url" text collate pg_catalog.ucs_basic not null,
  "resource_url_hash" varchar(64) collate pg_catalog.ucs_basic not null,
  "method" varchar(16) collate pg_catalog.ucs_basic not null,
  "payment_identifier" varchar(128) collate pg_catalog.ucs_basic,
  "request_fingerprint" varchar(64) collate pg_catalog.ucs_basic not null,
  "facilitator_transaction" varchar(128) collate pg_catalog.ucs_basic,
  "status" "x402_payment_status" not null default 'VERIFIED',
  "send_status" "provider_request_status" not null default 'not_sent',
  "claimed_until" timestamp(6) with time zone,
  "delivered_at" timestamp(6) with time zone,
  "kept_at" timestamp(6) with time zone,
  "customer_id" uuid,
  "agent_identity_id" uuid,
  "authorization_policy_id" uuid,
  "created_at" timestamp(6) with time zone not null default statement_timestamp(),
  "updated_at" timestamp(6) with time zone not null default statement_timestamp(),
  constraint "senly_domain_f3accd77" check ("claimed_until" is null or (isfinite("claimed_until") and "claimed_until" >= '1000-01-01 00:00:00.000000+00' and "claimed_until" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_dd447e63" check ("delivered_at" is null or (isfinite("delivered_at") and "delivered_at" >= '1000-01-01 00:00:00.000000+00' and "delivered_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_de53d599" check ("kept_at" is null or (isfinite("kept_at") and "kept_at" >= '1000-01-01 00:00:00.000000+00' and "kept_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_368299ff" check ("created_at" is null or (isfinite("created_at") and "created_at" >= '1000-01-01 00:00:00.000000+00' and "created_at" <= '9999-12-31 23:59:59.499999+00')),
  constraint "senly_domain_6cdfbee2" check ("updated_at" is null or (isfinite("updated_at") and "updated_at" >= '1000-01-01 00:00:00.000000+00' and "updated_at" <= '9999-12-31 23:59:59.499999+00'))
);

create index "x402_payments_intent_idx" on "x402_payments" ("payment_intent_id");

create index "x402_payments_status_idx" on "x402_payments" ("status", "created_at");

create unique index "x402_payments_authorization_key" on "x402_payments" ("network", "asset_id", "payer", "nonce");

create unique index "x402_payments_identifier_key" on "x402_payments" ("resource_url_hash", "payment_identifier") where "payment_identifier" is not null;

create unique index "x402_payments_attempt_key" on "x402_payments" ("attempt_id");

create table "currencies" (
  "code" varchar(3) collate pg_catalog.ucs_basic not null primary key,
  "exponent" integer not null,
  "active" boolean not null,
  constraint "currencies_code_check" check ("code" ~ '^[A-Z]{3}$'),
  constraint "currencies_exponent_check" check ("exponent" in (0, 1, 2, 3, 4))
);

insert into "currencies" ("code", "exponent", "active") values ('AED', 2, true), ('AFN', 2, true), ('ALL', 2, true), ('AMD', 2, true), ('AOA', 2, true), ('ARS', 2, true), ('AUD', 2, true), ('AWG', 2, true), ('AZN', 2, true), ('BAM', 2, true), ('BBD', 2, true), ('BDT', 2, true), ('BHD', 3, true), ('BIF', 0, true), ('BMD', 2, true), ('BND', 2, true), ('BOB', 2, true), ('BOV', 2, true), ('BRL', 2, true), ('BSD', 2, true), ('BTN', 2, true), ('BWP', 2, true), ('BYN', 2, true), ('BZD', 2, true), ('CAD', 2, true), ('CDF', 2, true), ('CHE', 2, true), ('CHF', 2, true), ('CHW', 2, true), ('CLF', 4, true), ('CLP', 0, true), ('CNY', 2, true), ('COP', 2, true), ('COU', 2, true), ('CRC', 2, true), ('CUP', 2, true), ('CVE', 2, true), ('CZK', 2, true), ('DJF', 0, true), ('DKK', 2, true), ('DOP', 2, true), ('DZD', 2, true), ('EGP', 2, true), ('ERN', 2, true), ('ETB', 2, true), ('EUR', 2, true), ('FJD', 2, true), ('FKP', 2, true), ('GBP', 2, true), ('GEL', 2, true), ('GHS', 2, true), ('GIP', 2, true), ('GMD', 2, true), ('GNF', 0, true), ('GTQ', 2, true), ('GYD', 2, true), ('HKD', 2, true), ('HNL', 2, true), ('HTG', 2, true), ('HUF', 2, true), ('IDR', 2, true), ('ILS', 2, true), ('INR', 2, true), ('IQD', 3, true), ('IRR', 2, true), ('ISK', 0, true), ('JMD', 2, true), ('JOD', 3, true), ('JPY', 0, true), ('KES', 2, true), ('KGS', 2, true), ('KHR', 2, true), ('KMF', 0, true), ('KPW', 2, true), ('KRW', 0, true), ('KWD', 3, true), ('KYD', 2, true), ('KZT', 2, true), ('LAK', 2, true), ('LBP', 2, true), ('LKR', 2, true), ('LRD', 2, true), ('LSL', 2, true), ('LYD', 3, true), ('MAD', 2, true), ('MDL', 2, true), ('MGA', 2, true), ('MKD', 2, true), ('MMK', 2, true), ('MNT', 2, true), ('MOP', 2, true), ('MRU', 2, true), ('MUR', 2, true), ('MVR', 2, true), ('MWK', 2, true), ('MXN', 2, true), ('MXV', 2, true), ('MYR', 2, true), ('MZN', 2, true), ('NAD', 2, true), ('NGN', 2, true), ('NIO', 2, true), ('NOK', 2, true), ('NPR', 2, true), ('NZD', 2, true), ('OMR', 3, true), ('PAB', 2, true), ('PEN', 2, true), ('PGK', 2, true), ('PHP', 2, true), ('PKR', 2, true), ('PLN', 2, true), ('PYG', 0, true), ('QAR', 2, true), ('RON', 2, true), ('RSD', 2, true), ('RUB', 2, true), ('RWF', 0, true), ('SAR', 2, true), ('SBD', 2, true), ('SCR', 2, true), ('SDG', 2, true), ('SEK', 2, true), ('SGD', 2, true), ('SHP', 2, true), ('SLE', 2, true), ('SOS', 2, true), ('SRD', 2, true), ('SSP', 2, true), ('STN', 2, true), ('SVC', 2, true), ('SYP', 2, true), ('SZL', 2, true), ('THB', 2, true), ('TJS', 2, true), ('TMT', 2, true), ('TND', 3, true), ('TOP', 2, true), ('TRY', 2, true), ('TTD', 2, true), ('TWD', 2, true), ('TZS', 2, true), ('UAH', 2, true), ('UGX', 0, true), ('USD', 2, true), ('USN', 2, true), ('UYI', 0, true), ('UYU', 2, true), ('UYW', 4, true), ('UZS', 2, true), ('VED', 2, true), ('VES', 2, true), ('VND', 0, true), ('VUV', 0, true), ('WST', 2, true), ('XAD', 2, true), ('XAF', 0, true), ('XCD', 2, true), ('XCG', 2, true), ('XOF', 0, true), ('XPF', 0, true), ('YER', 2, true), ('ZAR', 2, true), ('ZMW', 2, true), ('ZWG', 2, true);

alter table "customers" add constraint "customers_test_clock_id_test_clocks_id_fk_0" foreign key ("test_clock_id") references "test_clocks" ("id") on delete restrict;

alter table "customer_balances" add constraint "customer_balances_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "customer_balances" add constraint "customer_balances_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "customer_balance_transactions" add constraint "customer_balance_transactions_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "customer_balance_transactions" add constraint "customer_balance_transactions_invoice_fk" foreign key ("invoice_id") references "invoices" ("id") on delete restrict;

alter table "customer_balance_transactions" add constraint "customer_balance_transactions_subscription_fk" foreign key ("subscription_id") references "subscriptions" ("id") on delete restrict;

alter table "customer_balance_transactions" add constraint "customer_balance_transactions_payment_receipt_fk" foreign key ("payment_receipt_id") references "payment_receipts" ("id") on delete restrict;

alter table "customer_balance_transactions" add constraint "customer_balance_transactions_payment_intent_fk" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete restrict;

alter table "customer_balance_transactions" add constraint "customer_balance_transactions_refund_fk" foreign key ("refund_id") references "refunds" ("id") on delete restrict;

alter table "customer_balance_transactions" add constraint "customer_balance_transactions_payout_fk" foreign key ("payout_id") references "payouts" ("id") on delete restrict;

alter table "customer_balance_transactions" add constraint "customer_balance_transactions_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "agent_authorization_policies" add constraint "agent_auth_policies_agent_identity_id_fk" foreign key ("agent_identity_id") references "agent_identities" ("id") on delete cascade;

alter table "agent_authorization_policy_limits" add constraint "agent_auth_policy_limits_policy_fk" foreign key ("policy_id") references "agent_authorization_policies" ("id") on delete cascade;

alter table "agent_authorization_policy_limits" add constraint "agent_authorization_policy_limits_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "products" add constraint "products_default_price_id_prices_id_fk_0" foreign key ("default_price_id") references "prices" ("id") on delete set null;

alter table "prices" add constraint "prices_product_id_products_id_fk_0" foreign key ("product_id") references "products" ("id") on delete restrict;

alter table "prices" add constraint "prices_meter_id_meters_id_fk_1" foreign key ("meter_id") references "meters" ("id") on delete restrict;

alter table "prices" add constraint "prices_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "price_tiers" add constraint "price_tiers_price_id_prices_id_fk_0" foreign key ("price_id") references "prices" ("id") on delete cascade;

alter table "price_tiers" add constraint "price_tiers_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "payment_methods" add constraint "payment_methods_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "discounts" add constraint "discounts_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "discount_products" add constraint "discount_products_discount_id_discounts_id_fk_0" foreign key ("discount_id") references "discounts" ("id") on delete cascade;

alter table "discount_products" add constraint "discount_products_product_id_products_id_fk_1" foreign key ("product_id") references "products" ("id") on delete cascade;

alter table "discount_prices" add constraint "discount_prices_discount_id_discounts_id_fk_0" foreign key ("discount_id") references "discounts" ("id") on delete cascade;

alter table "discount_prices" add constraint "discount_prices_price_id_prices_id_fk_1" foreign key ("price_id") references "prices" ("id") on delete cascade;

alter table "discount_customers" add constraint "discount_customers_discount_id_discounts_id_fk_0" foreign key ("discount_id") references "discounts" ("id") on delete cascade;

alter table "discount_customers" add constraint "discount_customers_customer_id_customers_id_fk_1" foreign key ("customer_id") references "customers" ("id") on delete cascade;

alter table "discount_codes" add constraint "discount_codes_discount_fk" foreign key ("discount_id") references "discounts" ("id") on delete restrict;

alter table "discount_codes" add constraint "discount_codes_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "discount_redemptions" add constraint "discount_redemptions_discount_id_discounts_id_fk_0" foreign key ("discount_id") references "discounts" ("id") on delete restrict;

alter table "discount_redemptions" add constraint "discount_redemptions_customer_id_customers_id_fk_1" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "discount_redemptions" add constraint "discount_redemptions_discount_code_fk" foreign key ("discount_code_id") references "discount_codes" ("id") on delete restrict;

alter table "discount_redemptions" add constraint "discount_redemptions_invoice_id_invoices_id_fk_2" foreign key ("invoice_id") references "invoices" ("id") on delete set null;

alter table "discount_redemptions" add constraint "discount_redemptions_subscription_id_subscriptions_id_fk_3" foreign key ("subscription_id") references "subscriptions" ("id") on delete set null;

alter table "discount_redemptions" add constraint "discount_redemptions_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "subscriptions" add constraint "subscriptions_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "subscriptions" add constraint "subscriptions_payment_method_id_payment_methods_id_fk_1" foreign key ("payment_method_id") references "payment_methods" ("id") on delete set null;

alter table "subscriptions" add constraint "subscriptions_discount_id_discounts_id_fk_2" foreign key ("discount_id") references "discounts" ("id") on delete set null;

alter table "subscriptions" add constraint "subscriptions_test_clock_id_test_clocks_id_fk_0" foreign key ("test_clock_id") references "test_clocks" ("id") on delete restrict;

alter table "subscriptions" add constraint "subscriptions_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "subscription_items" add constraint "subscription_items_subscription_id_subscriptions_id_fk_0" foreign key ("subscription_id") references "subscriptions" ("id") on delete cascade;

alter table "subscription_items" add constraint "subscription_items_price_id_prices_id_fk_1" foreign key ("price_id") references "prices" ("id") on delete restrict;

alter table "subscription_items" add constraint "subscription_items_meter_id_meters_id_fk_2" foreign key ("meter_id") references "meters" ("id") on delete restrict;

alter table "subscription_items" add constraint "subscription_items_copied_from_item_id_fk_3" foreign key ("copied_from_item_id") references "subscription_items" ("id") on delete no action;

alter table "usage_records" add constraint "usage_records_subscription_id_subscriptions_id_fk_0" foreign key ("subscription_id") references "subscriptions" ("id") on delete restrict;

alter table "usage_records" add constraint "usage_records_subscription_item_id_subscription_items_id_fk_1" foreign key ("subscription_item_id") references "subscription_items" ("id") on delete restrict;

alter table "usage_records" add constraint "usage_records_price_id_prices_id_fk_2" foreign key ("price_id") references "prices" ("id") on delete restrict;

alter table "usage_events" add constraint "usage_events_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete set null;

alter table "meter_usage_rollups" add constraint "meter_usage_rollups_meter_fk" foreign key ("meter_id") references "meters" ("id") on delete cascade;

alter table "meter_usage_rollups" add constraint "meter_usage_rollups_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete cascade;

alter table "invoices" add constraint "invoices_payment_intent_id_payment_intents_id_fk" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete restrict;

alter table "invoices" add constraint "invoices_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "invoices" add constraint "invoices_subscription_id_subscriptions_id_fk_1" foreign key ("subscription_id") references "subscriptions" ("id") on delete set null;

alter table "invoices" add constraint "invoices_payment_method_id_payment_methods_id_fk_2" foreign key ("payment_method_id") references "payment_methods" ("id") on delete set null;

alter table "invoices" add constraint "invoices_test_clock_id_test_clocks_id_fk_0" foreign key ("test_clock_id") references "test_clocks" ("id") on delete restrict;

alter table "invoices" add constraint "invoices_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "invoice_line_items" add constraint "invoice_line_items_invoice_id_invoices_id_fk_0" foreign key ("invoice_id") references "invoices" ("id") on delete restrict;

alter table "invoice_line_items" add constraint "invoice_line_items_subscription_item_id_fk" foreign key ("subscription_item_id") references "subscription_items" ("id") on delete set null;

alter table "invoice_line_items" add constraint "invoice_line_items_price_id_prices_id_fk_2" foreign key ("price_id") references "prices" ("id") on delete set null;

alter table "invoice_line_items" add constraint "invoice_line_items_discount_id_discounts_id_fk_3" foreign key ("discount_id") references "discounts" ("id") on delete set null;

alter table "invoice_line_items" add constraint "invoice_line_items_meter_id_meters_id_fk_4" foreign key ("meter_id") references "meters" ("id") on delete set null;

alter table "invoice_line_items" add constraint "invoice_line_items_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "webhook_deliveries" add constraint "webhook_deliveries_endpoint_id_webhook_endpoints_id_fk_0" foreign key ("endpoint_id") references "webhook_endpoints" ("id") on delete restrict;

alter table "webhook_deliveries" add constraint "webhook_deliveries_event_id_events_id_fk_1" foreign key ("event_id") references "events" ("id") on delete restrict;

alter table "checkout_sessions" add constraint "checkout_sessions_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "checkout_sessions" add constraint "checkout_sessions_payment_intent_id_payment_intents_id_fk_1" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete set null;

alter table "checkout_sessions" add constraint "checkout_sessions_subscription_id_subscriptions_id_fk_2" foreign key ("subscription_id") references "subscriptions" ("id") on delete set null;

alter table "checkout_sessions" add constraint "checkout_sessions_payment_link_id_payment_links_id_fk_3" foreign key ("payment_link_id") references "payment_links" ("id") on delete set null;

alter table "checkout_sessions" add constraint "checkout_sessions_discount_id_discounts_id_fk_4" foreign key ("discount_id") references "discounts" ("id") on delete restrict;

alter table "checkout_sessions" add constraint "checkout_sessions_discount_code_fk" foreign key ("discount_code_id") references "discount_codes" ("id") on delete set null;

alter table "checkout_sessions" add constraint "checkout_sessions_test_clock_id_test_clocks_id_fk_0" foreign key ("test_clock_id") references "test_clocks" ("id") on delete restrict;

alter table "checkout_sessions" add constraint "checkout_sessions_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "checkout_session_line_items" add constraint "checkout_session_line_items_session_id_fk" foreign key ("session_id") references "checkout_sessions" ("id") on delete cascade;

alter table "checkout_session_line_items" add constraint "checkout_session_line_items_price_id_prices_id_fk_1" foreign key ("price_id") references "prices" ("id") on delete restrict;

alter table "payment_intents" add constraint "payment_intents_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "payment_intents" add constraint "payment_intents_subscription_id_subscriptions_id_fk_1" foreign key ("subscription_id") references "subscriptions" ("id") on delete set null;

alter table "payment_intents" add constraint "payment_intents_invoice_id_invoices_id_fk_2" foreign key ("invoice_id") references "invoices" ("id") on delete set null;

alter table "payment_intents" add constraint "payment_intents_test_clock_id_test_clocks_id_fk_0" foreign key ("test_clock_id") references "test_clocks" ("id") on delete restrict;

alter table "payment_intents" add constraint "payment_intent_latest_attempt_fk" foreign key ("latest_attempt_id") references "payment_attempts" ("id") on delete restrict;

alter table "payment_intents" add constraint "payment_intents_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "transactions" add constraint "transactions_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "transactions" add constraint "transactions_payment_intent_id_payment_intents_id_fk_1" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete restrict;

alter table "transactions" add constraint "transactions_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "payment_receipts" add constraint "payment_receipts_matched_invoice_id_invoices_id_fk_0" foreign key ("matched_invoice_id") references "invoices" ("id") on delete set null;

alter table "payment_receipts" add constraint "payment_receipts_payment_intent_id_payment_intents_id_fk_1" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete set null;

alter table "payment_receipts" add constraint "payment_receipts_transaction_record_id_transactions_id_fk_2" foreign key ("transaction_record_id") references "transactions" ("id") on delete set null;

alter table "payment_receipts" add constraint "payment_receipts_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "payment_receipts" add constraint "payment_receipts_settled_currency_registry_fk" foreign key ("settled_currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "payment_receipt_allocations" add constraint "payment_receipt_allocations_receipt_id_fk" foreign key ("receipt_id") references "payment_receipts" ("id") on delete restrict;

alter table "payment_receipt_allocations" add constraint "payment_receipt_allocations_payment_intent_id_fk" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete restrict;

alter table "payment_receipt_allocations" add constraint "payment_receipt_allocations_attempt_id_fk" foreign key ("attempt_id") references "payment_attempts" ("id") on delete restrict;

alter table "payment_receipt_allocations" add constraint "payment_receipt_allocations_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "provider_event_records" add constraint "provider_event_records_payment_intent_id_fk" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete restrict;

alter table "provider_event_records" add constraint "provider_event_records_checkout_session_id_fk" foreign key ("checkout_session_id") references "checkout_sessions" ("id") on delete restrict;

alter table "agent_quotes" add constraint "agent_quotes_agent_identity_id_agent_identities_id_fk_0" foreign key ("agent_identity_id") references "agent_identities" ("id") on delete restrict;

alter table "agent_quotes" add constraint "agent_quotes_authorization_policy_id_fk" foreign key ("authorization_policy_id") references "agent_authorization_policies" ("id") on delete restrict;

alter table "agent_quotes" add constraint "agent_quotes_customer_id_customers_id_fk_2" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "agent_quotes" add constraint "agent_quotes_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "agent_orders" add constraint "agent_orders_quote_id_agent_quotes_id_fk_0" foreign key ("quote_id") references "agent_quotes" ("id") on delete restrict;

alter table "agent_orders" add constraint "agent_orders_agent_identity_id_agent_identities_id_fk_1" foreign key ("agent_identity_id") references "agent_identities" ("id") on delete restrict;

alter table "agent_orders" add constraint "agent_orders_authorization_policy_id_fk" foreign key ("authorization_policy_id") references "agent_authorization_policies" ("id") on delete restrict;

alter table "agent_orders" add constraint "agent_orders_customer_id_customers_id_fk_3" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "agent_orders" add constraint "agent_orders_checkout_session_id_checkout_sessions_id_fk_4" foreign key ("checkout_session_id") references "checkout_sessions" ("id") on delete set null;

alter table "agent_orders" add constraint "agent_orders_payment_intent_id_payment_intents_id_fk_5" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete set null;

alter table "agent_orders" add constraint "agent_orders_invoice_id_invoices_id_fk_6" foreign key ("invoice_id") references "invoices" ("id") on delete set null;

alter table "agent_orders" add constraint "agent_orders_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "agent_order_approvals" add constraint "agent_order_approvals_order_id_fk" foreign key ("agent_order_id") references "agent_orders" ("id") on delete restrict;

alter table "subscription_schedules" add constraint "subscription_schedules_subscription_id_subscriptions_id_fk_0" foreign key ("subscription_id") references "subscriptions" ("id") on delete cascade;

alter table "subscription_schedules" add constraint "subscription_schedules_customer_id_customers_id_fk_1" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "refunds" add constraint "refunds_payment_intent_id_payment_intents_id_fk_0" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete restrict;

alter table "refunds" add constraint "refunds_transaction_id_transactions_id_fk_1" foreign key ("transaction_id") references "transactions" ("id") on delete set null;

alter table "refunds" add constraint "refunds_customer_id_customers_id_fk_2" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "refunds" add constraint "refunds_test_clock_id_test_clocks_id_fk_0" foreign key ("test_clock_id") references "test_clocks" ("id") on delete restrict;

alter table "refunds" add constraint "refunds_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "payouts" add constraint "payouts_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "payouts" add constraint "payouts_test_clock_id_test_clocks_id_fk_0" foreign key ("test_clock_id") references "test_clocks" ("id") on delete restrict;

alter table "payouts" add constraint "payouts_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "payout_limit_locks" add constraint "payout_limit_locks_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "ledger_entries" add constraint "ledger_entries_transaction_id_transactions_id_fk_0" foreign key ("transaction_id") references "transactions" ("id") on delete restrict;

alter table "ledger_entries" add constraint "ledger_entries_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "revenue_recognition_slices" add constraint "revenue_recognition_slices_invoice_id_invoices_id_fk_0" foreign key ("invoice_id") references "invoices" ("id") on delete restrict;

alter table "revenue_recognition_slices" add constraint "revenue_recognition_slices_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "product_benefits" add constraint "product_benefits_product_id_products_id_fk_0" foreign key ("product_id") references "products" ("id") on delete cascade;

alter table "product_benefits" add constraint "product_benefits_benefit_id_benefits_id_fk_1" foreign key ("benefit_id") references "benefits" ("id") on delete restrict;

alter table "benefit_grants" add constraint "benefit_grants_benefit_id_benefits_id_fk_0" foreign key ("benefit_id") references "benefits" ("id") on delete restrict;

alter table "benefit_grants" add constraint "benefit_grants_customer_id_customers_id_fk_1" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "benefit_grants" add constraint "benefit_grants_subscription_id_subscriptions_id_fk_2" foreign key ("subscription_id") references "subscriptions" ("id") on delete set null;

alter table "benefit_grants" add constraint "benefit_grants_payment_intent_id_payment_intents_id_fk_3" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete set null;

alter table "license_keys" add constraint "license_keys_benefit_grant_id_benefit_grants_id_fk_0" foreign key ("benefit_grant_id") references "benefit_grants" ("id") on delete restrict;

alter table "license_keys" add constraint "license_keys_customer_id_customers_id_fk_1" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "license_key_activations" add constraint "license_key_activations_license_key_id_license_keys_id_fk_0" foreign key ("license_key_id") references "license_keys" ("id") on delete cascade;

alter table "customer_meter_credits" add constraint "customer_meter_credits_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "customer_meter_credits" add constraint "customer_meter_credits_meter_id_meters_id_fk_1" foreign key ("meter_id") references "meters" ("id") on delete restrict;

alter table "customer_meter_credits" add constraint "customer_meter_credits_benefit_grant_id_benefit_grants_id_fk_2" foreign key ("benefit_grant_id") references "benefit_grants" ("id") on delete set null;

alter table "customer_meter_credit_balances" add constraint "customer_meter_credit_balances_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "customer_meter_credit_balances" add constraint "customer_meter_credit_balances_meter_fk" foreign key ("meter_id") references "meters" ("id") on delete restrict;

alter table "customer_meter_credit_consumptions" add constraint "customer_meter_credit_consumptions_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "customer_meter_credit_consumptions" add constraint "customer_meter_credit_consumptions_meter_fk" foreign key ("meter_id") references "meters" ("id") on delete restrict;

alter table "customer_meter_credit_consumptions" add constraint "customer_meter_credit_consumptions_invoice_fk" foreign key ("invoice_id") references "invoices" ("id") on delete restrict;

alter table "customer_meter_credit_adjustments" add constraint "customer_meter_credit_adjustments_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "customer_meter_credit_adjustments" add constraint "customer_meter_credit_adjustments_meter_fk" foreign key ("meter_id") references "meters" ("id") on delete restrict;

alter table "customer_meter_credit_adjustments" add constraint "customer_meter_credit_adjustments_credit_fk" foreign key ("customer_meter_credit_id") references "customer_meter_credits" ("id") on delete restrict;

alter table "customer_meter_credit_allocations" add constraint "customer_meter_credit_allocations_consumption_fk" foreign key ("consumption_id") references "customer_meter_credit_consumptions" ("id") on delete restrict;

alter table "customer_meter_credit_allocations" add constraint "customer_meter_credit_allocations_credit_fk" foreign key ("customer_meter_credit_id") references "customer_meter_credits" ("id") on delete restrict;

alter table "customer_meter_credit_allocations" add constraint "customer_meter_credit_allocations_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "customer_meter_credit_allocations" add constraint "customer_meter_credit_allocations_meter_fk" foreign key ("meter_id") references "meters" ("id") on delete restrict;

alter table "customer_meter_credit_remainders" add constraint "customer_meter_credit_remainders_credit_fk" foreign key ("customer_meter_credit_id") references "customer_meter_credits" ("id") on delete restrict;

alter table "customer_meter_credit_remainders" add constraint "customer_meter_credit_remainders_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "customer_meter_credit_remainders" add constraint "customer_meter_credit_remainders_meter_fk" foreign key ("meter_id") references "meters" ("id") on delete restrict;

alter table "customer_meter_credit_remainders" add constraint "customer_meter_credit_remainders_test_clock_fk" foreign key ("test_clock_id") references "test_clocks" ("id") on delete restrict;

alter table "subscription_seats" add constraint "subscription_seats_subscription_item_id_fk" foreign key ("subscription_item_id") references "subscription_items" ("id") on delete cascade;

alter table "subscription_seats" add constraint "subscription_seats_customer_id_customers_id_fk_1" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "benefit_fulfillments" add constraint "benefit_fulfillments_benefit_grant_id_benefit_grants_id_fk_0" foreign key ("benefit_grant_id") references "benefit_grants" ("id") on delete restrict;

alter table "benefit_oauth_links" add constraint "benefit_oauth_links_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "benefit_files" add constraint "benefit_files_benefit_id_benefits_id_fk_0" foreign key ("benefit_id") references "benefits" ("id") on delete cascade;

alter table "provider_callbacks" add constraint "provider_callbacks_payment_intent_id_payment_intents_id_fk_0" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete set null;

alter table "provider_callbacks" add constraint "provider_callbacks_refund_id_refunds_id_fk_1" foreign key ("refund_id") references "refunds" ("id") on delete set null;

alter table "provider_callbacks" add constraint "provider_callbacks_payment_receipt_id_payment_receipts_id_fk_2" foreign key ("payment_receipt_id") references "payment_receipts" ("id") on delete set null;

alter table "provider_callbacks" add constraint "provider_callbacks_provider_event_record_id_fk_3" foreign key ("provider_event_record_id") references "provider_event_records" ("id") on delete set null;

alter table "provider_callbacks" add constraint "provider_callbacks_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "entitlement_overrides" add constraint "entitlement_overrides_subscription_id_fk" foreign key ("subscription_id") references "subscriptions" ("id") on delete cascade;

alter table "entitlement_overrides" add constraint "entitlement_overrides_customer_id_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "portal_sessions" add constraint "portal_sessions_customer_id_customers_id_fk_0" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "usage_alerts" add constraint "usage_alerts_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "usage_alerts" add constraint "usage_alerts_meter_fk" foreign key ("meter_id") references "meters" ("id") on delete restrict;

alter table "usage_alerts" add constraint "usage_alerts_subscription_item_fk" foreign key ("subscription_item_id") references "subscription_items" ("id") on delete cascade;

alter table "payment_links" add constraint "payment_links_test_clock_id_test_clocks_id_fk_0" foreign key ("test_clock_id") references "test_clocks" ("id") on delete restrict;

alter table "payment_links" add constraint "payment_links_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "credit_notes" add constraint "credit_notes_invoice_fk" foreign key ("invoice_id") references "invoices" ("id") on delete restrict;

alter table "credit_notes" add constraint "credit_notes_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "credit_notes" add constraint "credit_notes_refund_fk" foreign key ("refund_id") references "refunds" ("id") on delete restrict;

alter table "credit_notes" add constraint "credit_notes_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "limit_usage_counters" add constraint "limit_usage_counters_customer_id_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "limit_usage_changes" add constraint "limit_usage_changes_customer_id_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;

alter table "plugin_hook_deliveries" add constraint "plugin_hook_deliveries_event_fk" foreign key ("event_id") references "events" ("id") on delete restrict;

alter table "payment_attempts" add constraint "payment_attempts_payment_intent_id_payment_intents_id_fk_0" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete restrict;

alter table "payment_attempts" add constraint "payment_attempts_receipt_id_payment_receipts_id_fk_1" foreign key ("receipt_id") references "payment_receipts" ("id") on delete restrict;

alter table "payment_attempts" add constraint "payment_attempts_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "payment_attempt_match_keys" add constraint "payment_attempt_match_keys_attempt_fk" foreign key ("attempt_id") references "payment_attempts" ("id") on delete restrict;

alter table "payment_attempt_match_keys" add constraint "payment_attempt_match_keys_group_fk" foreign key ("group_id") references "payment_reservation_groups" ("id") on delete restrict;

alter table "reporting_values" add constraint "reporting_values_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "discount_currency_options" add constraint "discount_currency_options_discount_id_discounts_id_fk_0" foreign key ("discount_id") references "discounts" ("id") on delete cascade;

alter table "discount_currency_options" add constraint "discount_currency_options_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "price_currency_options" add constraint "price_currency_options_price_id_prices_id_fk_0" foreign key ("price_id") references "prices" ("id") on delete cascade;

alter table "price_currency_options" add constraint "price_currency_options_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "price_tier_currency_options" add constraint "price_tier_currency_options_price_tier_id_price_tiers_id_fk_0" foreign key ("price_tier_id") references "price_tiers" ("id") on delete cascade;

alter table "price_tier_currency_options" add constraint "price_tier_currency_options_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "operator_approvals" add constraint "operator_approvals_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "vat_bad_debt_reliefs" add constraint "vat_bad_debt_reliefs_invoice_id_fk" foreign key ("invoice_id") references "invoices" ("id") on delete restrict;

alter table "vat_bad_debt_reliefs" add constraint "vat_bad_debt_reliefs_currency_registry_fk" foreign key ("currency") references "currencies" ("code") on delete restrict on update restrict;

alter table "x402_payments" add constraint "x402_payments_intent_fk" foreign key ("payment_intent_id") references "payment_intents" ("id") on delete restrict;

alter table "x402_payments" add constraint "x402_payments_attempt_fk" foreign key ("attempt_id") references "payment_attempts" ("id") on delete restrict;

alter table "x402_payments" add constraint "x402_payments_customer_fk" foreign key ("customer_id") references "customers" ("id") on delete set null;

alter table "x402_payments" add constraint "x402_payments_agent_identity_fk" foreign key ("agent_identity_id") references "agent_identities" ("id") on delete set null;

alter table "x402_payments" add constraint "x402_payments_authorization_policy_fk" foreign key ("authorization_policy_id") references "agent_authorization_policies" ("id") on delete set null;

create table if not exists "senly_tables" ("table_name" varchar(64) not null, "owner" varchar(128) not null, primary key ("table_name"));

insert into "senly_tables" ("table_name", "owner") values ('customers', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('customer_balances', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('customer_balance_transactions', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('agent_identities', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('agent_authorization_policies', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('agent_authorization_policy_limits', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('products', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('prices', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('price_tiers', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payment_methods', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('discounts', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('discount_products', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('discount_prices', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('discount_customers', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('discount_codes', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('discount_redemptions', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('subscriptions', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('subscription_items', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('usage_records', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('meters', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('usage_events', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('meter_usage_rollups', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('invoices', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('invoice_line_items', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('events', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('idempotency_records', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('webhook_endpoints', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('webhook_deliveries', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('checkout_sessions', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('checkout_session_line_items', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payment_intents', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('transactions', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payment_receipts', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payment_receipt_allocations', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('provider_event_records', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('agent_quotes', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('agent_orders', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('agent_order_approvals', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('audit_logs', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('subscription_schedules', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('refunds', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payouts', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payout_limit_locks', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('ledger_entries', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('ledger_findings', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('revenue_recognition_slices', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('benefits', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('product_benefits', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('benefit_grants', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('license_keys', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('license_key_activations', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('customer_meter_credits', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('customer_meter_credit_balances', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('customer_meter_credit_consumptions', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('customer_meter_credit_adjustments', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('customer_meter_credit_allocations', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('customer_meter_credit_remainders', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('subscription_seats', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('benefit_fulfillments', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('benefit_oauth_links', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('benefit_files', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('test_clocks', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('provider_callbacks', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('entitlement_overrides', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('portal_sessions', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('usage_alerts', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payment_links', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('credit_notes', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('limit_usage_counters', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('limit_usage_changes', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('plugin_hook_deliveries', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payment_attempts', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payment_reservation_groups', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payment_attempt_match_keys', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('payment_instance_state', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('provider_network_accounts', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('provider_watch_cursors', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('reporting_values', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('discount_currency_options', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('price_currency_options', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('price_tier_currency_options', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('operator_approvals', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('provider_network_health', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('sequences', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('vat_bad_debt_reliefs', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('x402_payments', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";

insert into "senly_tables" ("table_name", "owner") values ('currencies', 'app') on conflict ("table_name") do update set "owner" = excluded."owner" where "senly_tables"."owner" is distinct from excluded."owner";
