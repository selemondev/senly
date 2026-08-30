import type { PaymentProvider } from "@senly/shared";
import type { CanonicalDarajaErrorCode } from "../providers/daraja/registry";
export type ProviderErrorCode = string | number;
export type ProviderId = PaymentProvider;
export const ERROR_TYPE = {
	INVALID_REQUEST: "INVALID_REQUEST_ERROR",
	PAYMENT: "PAYMENT_ERROR",
	AUTHENTICATION: "AUTHENTICATION_ERROR",
	RATE_LIMIT: "RATE_LIMIT_ERROR",
	PROVIDER: "PROVIDER_ERROR",
	API: "API_ERROR",
} as const;

export type DrizzleAdapterErrorCode =
	| "PROVIDER_DETECTION_FAILED"
	| "INVALID_PROVIDER"
	| "IR_MISSING_TABLE_NAME"
	| "IR_UNKNOWN_COLUMN_TYPE"
	| "IR_FK_UNKNOWN_TABLE"
	| "IR_MISSING_DECIMAL_PRECISION"
	| "IR_MISSING_DECIMAL_SCALE"
	| "IR_MISSING_ENUM_VALUES"
	| "IR_MISSING_STRING_LENGTH"
	| "IR_UNSAFE_OPERATOR";

export type ValidationErrorCode =
	// Column errors
	| "COLUMN_STRING_MISSING_LENGTH"
	| "COLUMN_STRING_LENGTH_OUT_OF_RANGE"
	| "COLUMN_DECIMAL_INVALID_PRECISION"
	| "COLUMN_DECIMAL_INVALID_SCALE"
	| "COLUMN_DECIMAL_SCALE_EXCEEDS_PRECISION"
	| "COLUMN_ENUM_NO_VALUES"
	| "COLUMN_ENUM_INVALID_VALUE"
	| "COLUMN_DEFAULT_NOW_INVALID_TYPE"
	| "COLUMN_CONFLICTING_DEFAULTS"
	| "COLUMN_NULL_DEFAULT_ON_NOT_NULL"
	| "COLUMN_BOOLEAN_INVALID_DEFAULT"
	| "COLUMN_PRIMARY_KEY_WITH_REFERENCES"
	| "COLUMN_ON_DELETE_WITHOUT_REFERENCES"
	| "COLUMN_ON_UPDATE_WITHOUT_REFERENCES"
	| "COLUMN_CHECK_INVALID_NAME"
	| "COLUMN_CHECK_EMPTY_EXPRESSION"
	// Table errors
	| "TABLE_INVALID_NAME"
	| "TABLE_DUPLICATE_COLUMN"
	| "TABLE_INVALID_COLUMN_NAME"
	| "TABLE_MULTIPLE_PRIMARY_KEYS"
	| "TABLE_INDEX_UNKNOWN_COLUMN"
	| "TABLE_UNIQUE_CONSTRAINT_UNKNOWN_COLUMN"
	// Schema errors
	| "SCHEMA_DUPLICATE_TABLE"
	| "SCHEMA_FK_UNKNOWN_TABLE"
	| "SCHEMA_FK_UNKNOWN_COLUMN"
	| "SCHEMA_FK_COLUMN_NOT_UNIQUE"
	// Plugin errors
	| "PLUGIN_DUPLICATE_NAME"
	| "PLUGIN_SELF_DEPENDENCY"
	| "PLUGIN_UNKNOWN_DEPENDENCY"
	| "PLUGIN_CIRCULAR_DEPENDENCY"
	| "PLUGIN_REDEFINES_TABLE"
	| "PLUGIN_COLUMN_COLLISION_BASE"
	| "PLUGIN_COLUMN_COLLISION_PLUGIN"
	| "PLUGIN_EXTENDS_UNKNOWN_TABLE";

export type ErrorType = (typeof ERROR_TYPE)[keyof typeof ERROR_TYPE];

export type ProviderAdapter = {
	id: ProviderId;
	mapErrorCode: (code: ProviderErrorCode) => CanonicalDarajaErrorCode;
};
interface Details {
	description: string;
	url: string;
}

export interface ErrorDefinition {
	statusCode: number;
	code: CanonicalDarajaErrorCode;
	type: ErrorType;
	message: string;
	description: string;
	url: string;
}

export interface ErrorDefinitionResponse {
	provider: ProviderId;
	statusCode: number;
	code: CanonicalDarajaErrorCode;
	type: ErrorType;
	message: string;
	details: Details;
}

export interface ErrorMap {
	errorCode: string | number;
	errorType: string;
}

export type ErrorResponse = {
	error: ErrorDefinitionResponse;
};

export type IndexableRegistry = Record<string, ErrorDefinition> & {
	unknown_error: ErrorDefinition;
};

export type PersistenceErrorRequestContext = {
	readonly path?: string;
	readonly method?: string;
	readonly body?: Record<string, unknown>;
	readonly requestId?: string;
};

export type DatabaseDriverError = {
	readonly code?: string;
	readonly constraint?: string;
	readonly detail?: string;
	readonly table?: string;
	readonly column?: string;
	readonly cause?: unknown;
};
