import { relative, resolve } from "node:path";

import { inspectProviders } from "@senly/core";
import {
	type PaybillRegistration,
	type PaybillResponseType,
	PaybillUrlError,
	registerPaybillUrls,
} from "@senly/provider/daraja";

import {
	discoverConfig,
	providerSettings,
	type LoadedConfig,
} from "../core/config";
import { CliError } from "../core/errors";
import { plain } from "../core/redact";
import { cli } from "../core/runner";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import { openDatabase } from "./database";
import { recordPaybillRegistration } from "./paybill-registration";

const parseResponseType = (value: string): PaybillResponseType => {
	switch (value.toLowerCase()) {
		case "completed":
			return "Completed";
		case "cancelled":
			return "Cancelled";
		default:
			throw new CliError({
				reason: "invalid_arguments",
				message: `Unknown response type ${plain(value)}.`,
				rows: [["Accepted", "completed, cancelled"]],
				fix: {
					text: "Run the command again with a supported response type.",
					command: cli(
						"paybill",
						"register-urls",
						"--response-type",
						"completed",
					),
				},
			});
	}
};

const saveRegistration = async (
	loaded: LoadedConfig,
	cwd: string,
	registration: Extract<PaybillRegistration, { status: "registered" }>,
): Promise<void> => {
	const database = await openDatabase(
		loaded.instance.options.database,
		relative(cwd, loaded.path) || loaded.path,
	);
	try {
		await recordPaybillRegistration(database, registration, new Date());
	} finally {
		await database.close().catch(() => {});
	}
};

const registerUrls = defineCommand({
	name: "register-urls",
	summary: "Register the paybill validation and confirmation URLs with M-PESA",
	context: ["billing-file", "database"],
	examples: [
		"npx @senly/cli paybill register-urls",
		"npx @senly/cli paybill register-urls --response-type cancelled",
	],
	notes: [
		"Set DARAJA_C2B_ENABLED=true and configure one Daraja paybill provider.",
		"Use a public HTTPS address in baseURL or SENLY_URL. The callback URLs include the billing path and provider registration name.",
		"The response type tells M-PESA what to do when the validation URL does not answer.",
		"If the short code already has URLs, check them in Daraja. Senly saves only registrations that M-PESA confirms.",
		"Senly records incoming paybill receipts for review. A confirmation alone does not credit a customer.",
	],
	options: {
		"response-type": {
			type: "string",
			hint: "<completed|cancelled>",
			default: "completed",
			summary: "What M-PESA does when the validation URL does not answer",
		},
	},
	result: t.object({
		registration: t.object({
			status: t.enum(["registered", "already_registered"]),
			short_code: t.string("The business short code"),
			response_type: t.enum(["Completed", "Cancelled"]),
			base_url: t.string("App address the URLs were built from"),
			confirmation_url: t.string("Registered confirmation URL"),
			validation_url: t.string("Registered validation URL"),
			response_code: t.nullable(t.string("M-PESA response code")),
			response_description: t.nullable(t.string("M-PESA response text")),
		}),
	}),
	run: async ({ options, cwd, output }) => {
		const responseType = parseResponseType(options["response-type"]);
		const loaded = await discoverConfig({
			cwd: resolve(cwd),
			config: options.config,
		});
		let registration: PaybillRegistration;
		try {
			const report = await inspectProviders(providerSettings(loaded));
			registration = await registerPaybillUrls({
				options: loaded.instance.options,
				callbacks: report.providers.flatMap(({ key, status, callbacks }) =>
					status === "active" && callbacks
						? callbacks.map((route) => ({ ...route, registration: key }))
						: [],
				),
				responseType,
			});
		} catch (error) {
			const cause = plain(
				error instanceof Error ? error.message : String(error),
			);
			throw error instanceof PaybillUrlError
				? new CliError({
						reason: "paybill_url_invalid",
						message: cause,
						fix: {
							text: "Check the public HTTPS address and enable paybill callbacks for the Daraja provider.",
							command: cli("doctor"),
						},
					})
				: new CliError({
						reason: "paybill_registration_failed",
						message: "M-PESA did not register the paybill URLs.",
						rows: [["Cause", cause]],
						fix: {
							text: "Check the provider configuration.",
							command: cli("doctor"),
						},
					});
		}
		if (registration.status === "registered") {
			await saveRegistration(loaded, resolve(cwd), registration).catch(
				(error: Error) => {
					output.warn(
						`Senly could not save the registration for doctor. ${plain(error.message)}`,
					);
				},
			);
			output.success(
				`Registered the validation and confirmation URLs for short code ${registration.short_code}.`,
			);
		} else {
			output.warn(
				`Short code ${registration.short_code} already has URLs. Check the URLs in Daraja against the requested URLs below.`,
			);
		}
		output.table(
			["Setting", "Value"],
			[
				...(registration.status === "registered"
					? [
							[
								"M-PESA answer",
								`${registration.response_code ?? ""} ${registration.response_description ?? ""}`.trim(),
							],
						]
					: []),
				[
					registration.status === "registered"
						? "validation URL"
						: "requested validation URL",
					registration.validation_url,
				],
				[
					registration.status === "registered"
						? "confirmation URL"
						: "requested confirmation URL",
					registration.confirmation_url,
				],
				["response type", registration.response_type],
			],
		);
		return { json: { registration } };
	},
});

export default defineCommand({
	name: "paybill",
	summary: "Set up paybill payments",
	group: "Set up",
	examples: ["npx @senly/cli paybill register-urls"],
	commands: {
		"register-urls": {
			summary: registerUrls.summary,
			load: async () => registerUrls,
		},
	},
});
