import { relative, resolve } from "node:path";

import {
	type PaybillRegistration,
	type PaybillResponseType,
	PaybillUrlError,
	registerPaybillUrls,
} from "@senly/core/daraja";

import { discoverConfig, type LoadedConfig } from "../core/config";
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
					text: "Run it again with:",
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
	registration: PaybillRegistration,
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
		"The URLs come from baseURL and basePath in the billing file, or SENLY_URL; M-PESA accepts only public https addresses.",
		"The response type is what M-PESA does when the validation URL does not answer.",
		"M-PESA keeps one registration per short code; a second run reports that the URLs are already registered.",
		"Each run that M-PESA answers is saved in audit_logs, and doctor warns when the app's address changes after it.",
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
			registration = await registerPaybillUrls({
				options: loaded.instance.options,
				responseType,
			});
		} catch (error) {
			const cause = plain(
				error instanceof Error ? error.message : String(error),
			);
			throw error instanceof PaybillUrlError
				? new CliError({
						reason: "paybill_url_invalid",
						message: "The paybill URLs can't be built.",
						rows: [["Cause", cause]],
						fix: {
							text: "Set the app's public address in the billing file or in .env:",
							command: "SENLY_URL=https://shop.example.co.ke",
						},
					})
				: new CliError({
						reason: "paybill_registration_failed",
						message: "M-PESA did not register the paybill URLs.",
						rows: [["Cause", cause]],
						fix: { text: "Check the setup with:", command: cli("doctor") },
					});
		}
		await saveRegistration(loaded, resolve(cwd), registration).catch(
			(error: Error) => {
				output.warn(
					`The registration was not saved, so doctor reports the paybill URLs as unregistered. Cause: ${plain(error.message)}`,
				);
			},
		);
		if (registration.status === "already_registered") {
			output.progress(
				`The validation and confirmation URLs are already registered for short code ${registration.short_code}.`,
			);
		} else {
			output.success(
				`Registered the validation and confirmation URLs for short code ${registration.short_code}.`,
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
				["validation URL", registration.validation_url],
				["confirmation URL", registration.confirmation_url],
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
