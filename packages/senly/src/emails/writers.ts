import type { EmailJobData } from "../types/queues.interface";
import type { EmailContent } from "./brand";

export type EmailType = EmailJobData["type"];

export type EmailData<TType extends EmailType> = Extract<
	EmailJobData,
	{ type: TType }
>["data"];

export interface EmailWriterContext {
	customerId: string;
	to: string;
	timeZone: string;
	defaults: EmailContent;
}

/** Returns the subject, HTML and text of one email type from the same data as the default text. */
export type EmailWriter<TType extends EmailType> = (
	data: EmailData<TType>,
	context: EmailWriterContext,
) => EmailContent | Promise<EmailContent>;

/** Writers by email type; a type with no writer keeps the default text. */
export type EmailWriters = { [TType in EmailType]?: EmailWriter<TType> };

export class EmailWriterOutputError extends Error {}

const FIELDS = ["subject", "html", "text"] as const;

export const writeEmailContent = async (
	writers: EmailWriters | undefined,
	job: EmailJobData,
	timeZone: string,
	defaults: EmailContent,
): Promise<EmailContent> => {
	const writer = writers?.[job.type] as
		| ((
				data: EmailJobData["data"],
				context: EmailWriterContext,
		  ) => EmailContent | Promise<EmailContent>)
		| undefined;
	if (!writer) return defaults;
	const written = await writer(job.data, {
		customerId: job.customer_id,
		to: job.to,
		timeZone,
		defaults,
	});
	for (const field of FIELDS) {
		if (typeof written?.[field] !== "string" || written[field].trim() === "") {
			throw new EmailWriterOutputError(
				`The ${job.type} email writer returned no ${field}`,
			);
		}
	}
	return {
		subject: written.subject,
		html: written.html,
		text: written.text,
	};
};
