import { CommandChip, Section, highlightCode } from "@/components/landing/kit";

import { EmailsShowcase, type ProviderVariant } from "./emails-showcase";

const PROVIDERS = [
	{
		id: "resend",
		name: "Resend",
		fn: "resendAdapter",
		path: "resend-adapter",
		args: "{ apiKey, from }",
	},
	{
		id: "postmark",
		name: "Postmark",
		fn: "postmarkAdapter",
		path: "postmark-adapter",
		args: "{ serverToken, from }",
	},
	{
		id: "sendgrid",
		name: "SendGrid",
		fn: "sendgridAdapter",
		path: "sendgrid-adapter",
		args: "{ apiKey, from }",
	},
	{
		id: "ses",
		name: "Amazon SES",
		fn: "awsSesAdapter",
		path: "aws-ses-adapter",
		args: "{ region, from }",
	},
	{
		id: "mailersend",
		name: "Mailersend",
		fn: "mailerSendAdapter",
		path: "mailersend-adapter",
		args: "{ apiKey, from }",
	},
	{
		id: "nodemailer",
		name: "Nodemailer",
		fn: "nodemailerAdapter",
		path: "nodemailer-adapter",
		args: "{ host, port, auth, from }",
	},
] as const;

function configFor({ fn, path, args }: (typeof PROVIDERS)[number]) {
	return `import { createSenly } from "@senly/core";
import { ${fn} } from "@senly/email/${path}";

export const billing = createSenly({
	appName: "Acme",
	email: ${fn}(${args}),
});`;
}

export async function Emails() {
	const variants: ProviderVariant[] = await Promise.all(
		PROVIDERS.map(async (provider) => ({
			id: provider.id,
			name: provider.name,
			html: await highlightCode(configFor(provider), "ts", [2, 6]),
		})),
	);
	return (
		<Section
			id="emails"
			label="Emails"
			title="Emails your customers expect."
			lede="Invoices, reminders, failed-payment and trial notices go out on their own, through the email provider you already use."
			actionSlot={
				<CommandChip
					command="bun add @senly/email"
					label="Copy install command"
				/>
			}
		>
			<EmailsShowcase variants={variants} />
		</Section>
	);
}
