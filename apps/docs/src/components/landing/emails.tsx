import awsSes from "@snippets/emails/aws-ses.ts?raw";
import mailersend from "@snippets/emails/mailersend.ts?raw";
import nodemailer from "@snippets/emails/nodemailer.ts?raw";
import postmark from "@snippets/emails/postmark.ts?raw";
import resend from "@snippets/emails/resend.ts?raw";
import sendgrid from "@snippets/emails/sendgrid.ts?raw";

import { CommandChip, Section, highlightCode } from "@/components/landing/kit";

import { EmailsShowcase, type ProviderVariant } from "./emails-showcase";

const PROVIDERS = [
	{ id: "resend", name: "Resend", fn: "resendAdapter", source: resend },
	{ id: "postmark", name: "Postmark", fn: "postmarkAdapter", source: postmark },
	{ id: "sendgrid", name: "SendGrid", fn: "sendgridAdapter", source: sendgrid },
	{ id: "ses", name: "Amazon SES", fn: "awsSesAdapter", source: awsSes },
	{
		id: "mailersend",
		name: "Mailersend",
		fn: "mailerSendAdapter",
		source: mailersend,
	},
	{
		id: "nodemailer",
		name: "Nodemailer",
		fn: "nodemailerAdapter",
		source: nodemailer,
	},
] as const;

function changedLines(code: string, fn: string) {
	const lines = code.split("\n");
	const marked: number[] = [];
	let inside = false;
	lines.forEach((line, index) => {
		if (line.startsWith("import") && line.includes(fn)) marked.push(index + 1);
		if (line.includes(`email: ${fn}(`)) inside = true;
		if (inside) marked.push(index + 1);
		if (inside && line.trim() === "}),") inside = false;
	});
	return marked;
}

export async function Emails() {
	const shown = PROVIDERS.map((provider) => ({
		...provider,
		// Snippets sit one folder below auth.ts/db.ts so tsc can check them; the
		// visitor's billing.ts sits next to those files, as in the hero.
		code: provider.source.trimEnd().replaceAll('from "../', 'from "./'),
	}));
	const lineCount = Math.max(
		...shown.map(({ code }) => code.split("\n").length),
	);
	const variants: ProviderVariant[] = await Promise.all(
		shown.map(async ({ id, name, fn, code }) => ({
			id,
			name,
			fn,
			html: await highlightCode(code, "ts", changedLines(code, fn)),
		})),
	);
	return (
		<Section
			id="emails"
			label="Emails"
			title="Emails your customers expect."
			lede="Invoices, reminders, failed-payment and trial notices go out on their own, through the email provider you already use."
			actionSlot={<CommandChip install="@senly/email" />}
		>
			<EmailsShowcase variants={variants} lineCount={lineCount} />
		</Section>
	);
}
