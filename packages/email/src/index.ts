export interface EmailAddress {
	email: string;
	name?: string;
}

export type EmailRecipient = string | EmailAddress;

export interface EmailAttachment {
	filename: string;
	content: string | Uint8Array;
	contentType?: string;
	contentId?: string;
	disposition?: "attachment" | "inline";
}

/** Transactional email message with plain-text and HTML alternatives. */
export interface EmailMessage {
	from: EmailAddress;
	to: EmailRecipient | readonly EmailRecipient[];
	cc?: EmailRecipient | readonly EmailRecipient[];
	bcc?: EmailRecipient | readonly EmailRecipient[];
	replyTo?: EmailRecipient | readonly EmailRecipient[];
	subject: string;
	text: string;
	html: string;
	headers?: Readonly<Record<string, string>>;
	attachments?: readonly EmailAttachment[];
}

/** Provider adapter that sends one transactional email message. */
export interface EmailAdapter<TResult = unknown> {
	send(message: Readonly<EmailMessage>): Promise<TResult>;
}

/** Preserves the concrete type of an email adapter declaration. */
export const defineEmailAdapter = <TAdapter extends EmailAdapter>(
	adapter: TAdapter,
): TAdapter => adapter;
