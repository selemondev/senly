export interface EmailBrand {
	name: string;
	logoUrl?: string;
	supportEmail?: string;
}

export interface EmailAdapterOptions {
	from: string;
	replyTo?: string;
	brand?: EmailBrand;
}

/** Transactional email message with plain-text and HTML alternatives. */
export interface SendParams {
	to: string | readonly string[];
	subject: string;
	html: string;
	text: string;
	replyTo?: string;
	cc?: readonly string[];
	bcc?: readonly string[];
}

export interface SendResult {
	id?: string;
	provider: string;
	accepted: readonly string[];
	rejected?: readonly string[];
}

/** Provider adapter that sends one transactional email message. */
export interface EmailAdapter<TResult = SendResult> {
	send(params: Readonly<SendParams>): Promise<TResult>;
}

export type EmailAdapterFactory<
	TOptions,
	TAdapter extends EmailAdapter = EmailAdapter,
> = (options: TOptions) => TAdapter;

/** Preserves the concrete type of an email adapter declaration. */
export const defineEmailAdapter = <TAdapter extends EmailAdapter<unknown>>(
	adapter: TAdapter,
): TAdapter => adapter;

export class SenlyError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(
			message,
			options?.cause === undefined ? undefined : { cause: options.cause },
		);
		this.name = "SenlyError";
		Error.captureStackTrace?.(this, SenlyError);
	}
}

export class EmailDeliveryError extends Error {
	readonly provider: string;
	readonly retryable: boolean;

	constructor(
		message: string,
		options: {
			provider: string;
			retryable?: boolean;
			cause?: unknown;
		},
	) {
		super(
			message,
			options.cause === undefined ? undefined : { cause: options.cause },
		);
		this.name = "EmailDeliveryError";
		this.provider = options.provider;
		this.retryable = options.retryable ?? true;
		Error.captureStackTrace?.(this, EmailDeliveryError);
	}
}

export type EmailMessage = SendParams;
export type EmailSendResult = SendResult;
