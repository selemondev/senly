export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogOutcome =
	| "success"
	| "failed"
	| "ignored"
	| "duplicate"
	| "duplicate_work_skipped"
	| "degraded"
	| "replayed"
	| "retried"
	| "started"
	| "info";

export type LogFieldValue =
	| string
	| number
	| boolean
	| bigint
	| null
	| undefined
	| Date
	| Error
	| RegExp
	| URL
	| readonly LogFieldValue[]
	| { readonly [key: string]: LogFieldValue };

export interface LogFields {
	request?: {
		requestId?: string | null;
		method?: string | null;
		route?: string | null;
		statusCode?: number | null;
		durationMs?: number | null;
		userAgent?: string | null;
		ip?: string | null;
	};
	actor?: {
		userId?: string | null;
		customerId?: string | null;
		accountId?: string | null;
		workspaceId?: string | null;
	};
	provider?: {
		provider?: string | null;
		providerEventId?: string | null;
		providerTransactionId?: string | null;
		providerAccountId?: string | null;
		callbackType?: string | null;
	};
	payment?: {
		paymentIntentId?: string | null;
		invoiceId?: string | null;
		subscriptionId?: string | null;
		amount?: number | null;
		currency?: string | null;
		status?: string | null;
	};
	queue?: {
		queueName?: string | null;
		jobId?: string | null;
		attempt?: number | null;
		workerName?: string | null;
	};
	idempotency?: {
		scope?: string | null;
		key?: string | null;
		requestHash?: string | null;
		replayed?: boolean | null;
		duplicate?: boolean | null;
	};
	coordination?: {
		mechanism?: string | null;
		leaseKey?: string | null;
		reason?: string | null;
		ttlMs?: number | null;
		degraded?: boolean | null;
	};
	database?: {
		adapter?: string | null;
		provider?: string | null;
		transactionId?: string | null;
	};
	error?: {
		name?: string | null;
		code?: string | null;
		message?: string | null;
		statusCode?: number | null;
		cause?: string | null;
		stack?: string | null;
	};
	audit?: {
		action?: string | null;
		objectType?: string | null;
		objectId?: string | null;
		reason?: string | null;
	};
	runtime?: {
		service?: string | null;
		environment?: string | null;
		version?: string | null;
		baseURL?: string | null;
		tunnelURL?: string | null;
	};
	event?: {
		id?: string | null;
		type?: string | null;
		timestamp?: number | null;
		data?: LogFieldValue;
	};
	outcome?: LogOutcome;
	domain?: string;
	action?: string;
	details?: LogFieldValue;
	apiEvent?: LogFieldValue;
	related?: LogFieldValue;
	resource?: LogFieldValue;
}

export type LogFieldInput = LogFields & Record<string, LogFieldValue>;
