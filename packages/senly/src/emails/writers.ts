import type { EmailBrand } from "@senly/email";
import * as z from "zod";

import {
	resolveWriter,
	type WriterName,
	type WriterData,
} from "../notifications/writers";
import type { EmailJobData } from "../types/queues.interface";
import type { EmailContent } from "./brand";

export type EmailType = EmailJobData["type"];

export type EmailData<TType extends EmailType | WriterName> =
	TType extends WriterName
		? WriterData<TType>
		: Extract<EmailJobData, { type: TType }>["data"];

export interface EmailWriterContext {
	customerId: string;
	to: string;
	timeZone: string;
	defaults: EmailContent;
	brand?: EmailBrand;
}

/** Returns the subject, HTML and text of one email type from the same data as the default text. */
export type EmailWriter<TType extends EmailType | WriterName> = (
	data: EmailData<TType>,
	context: EmailWriterContext,
) => EmailContent | Promise<EmailContent>;

export type EmailWriters<Name extends WriterName = WriterName> = {
	[TType in Name | EmailType]?: EmailWriter<TType>;
};

export class EmailWriterOutputError extends Error {}

const FIELDS = ["subject", "html", "text"] as const;
const nonEmptyFieldSchema = z.string().refine((value) => value.trim() !== "");

export const writeEmailContent = async (
	writers: EmailWriters | undefined,
	job: EmailJobData,
	timeZone: string,
	defaults: EmailContent,
	brand?: EmailBrand,
): Promise<EmailContent> => {
	if (!writers) return defaults;
	const context: EmailWriterContext = {
		customerId: job.customer_id,
		to: job.to,
		timeZone,
		defaults,
	};
	if (brand) {
		context.brand = brand;
	}
	const result = await resolveWriter<EmailWriterContext, EmailContent>(
		writers,
		job,
		context,
	);
	let written: EmailContent;
	if (result.matched) {
		written = result.value;
	} else {
		// SAFETY: job is a discriminated union keyed by job.type, so writers[job.type] accepts job.data.
		const writer = writers[job.type] as
			| ((
					data: EmailJobData["data"],
					context: EmailWriterContext,
			  ) => EmailContent | Promise<EmailContent>)
			| undefined;
		if (!writer) return defaults;
		written = await writer(job.data, context);
	}
	for (const field of FIELDS) {
		if (!nonEmptyFieldSchema.safeParse(written?.[field]).success) {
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
