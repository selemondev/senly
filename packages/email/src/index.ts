export interface EmailBrand {
	/** Name shown in the header of every customer email. */
	name: string;
	/** Absolute https address of a logo image shown above the name. */
	logoUrl?: string;
	/** Reply-to address of every customer email. */
	supportEmail?: string;
}

export interface EmailAdapterOptions {
	from: string;
	replyTo?: string;
	brand?: EmailBrand;
}

export interface SendParams {
	idempotencyKey?: string;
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

export interface EmailDelivery {
	id: string;
	status: "queued" | "processing" | "accepted" | "failed";
	deliveryStatus:
		| "delivered"
		| "delayed"
		| "bounced"
		| "complaint"
		| "rejected"
		| null;
	detail: string | null;
	deliveryAt: number | null;
}

export interface EmailDeliveryEvent {
	eventId: string;
	id: string;
	deliveryStatus: NonNullable<EmailDelivery["deliveryStatus"]>;
	occurredAt: number;
	failureCode: string | null;
}

export interface EmailAdapter<TResult = SendResult> {
	/** Provider name reported in telemetry; built-in adapters set it, custom adapters may omit it. */
	provider?: string;
	supportsIdempotency?: boolean;
	deliveryScope?: string;
	getDelivery?(id: string): Promise<EmailDelivery>;
	verifyWebhook?(body: Uint8Array, headers: Headers): EmailDeliveryEvent | null;
	/** Brand whose name and logo head every customer email; built-in adapters expose their `brand` option. */
	brand?: EmailBrand;
	send(params: Readonly<SendParams>): Promise<TResult>;
}

export type EmailAdapterFactory<
	TOptions,
	TAdapter extends EmailAdapter = EmailAdapter,
> = (options: TOptions) => TAdapter;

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
	readonly deliveryUnknown: boolean;

	constructor(
		message: string,
		options: {
			provider: string;
			retryable?: boolean;
			deliveryUnknown?: boolean;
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
		this.deliveryUnknown = options.deliveryUnknown ?? false;
		Error.captureStackTrace?.(this, EmailDeliveryError);
	}
}

export type EmailMessage = SendParams;
export type EmailSendResult = SendResult;
