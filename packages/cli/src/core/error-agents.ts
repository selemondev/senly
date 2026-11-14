import type { AgentGuidance } from "@senly/core/errors";

const none = (instruction: string): AgentGuidance => ({
	retry: "none",
	needs_customer: false,
	instruction,
});

const wait = (seconds: number, instruction: string): AgentGuidance => ({
	retry: "after_wait",
	wait_seconds: seconds,
	needs_customer: false,
	instruction,
});

const doctor = none(
	"Run the doctor command in fix and correct what it reports, then run the command again.",
);

/** The agent block for each error code the CLI reports. */
export const CLI_ERROR_AGENT = {
	UNEXPECTED: doctor,
	USAGE: none(
		"Run the command in fix to list the accepted arguments, then run the command again with valid ones.",
	),
	UNKNOWN_FLAG: none(
		"Run the command again without the flag named in message; the command in fix lists the accepted flags.",
	),
	CONFIG_NOT_FOUND: none(
		"Pass the billing file with --config, or run init to create one, then run the command again.",
	),
	CONFIG_LOAD_FAILED: none(
		"Correct the error named in why in the billing file, then run the command again.",
	),
	APP_URL_MISSING: none(
		"Run the command again with --url set to the app's address, or set SENLY_URL in .env.",
	),
	APP_URL_INVALID: none(
		"Run the command again with --url set to a full address such as http://localhost:3000.",
	),
	APP_NOT_LOCAL: none(
		"Run the command again with --url set to the dev server on this machine; add --allow-remote only when the task is to write test records to the app named in why.",
	),
	APP_UNREACHABLE: none(
		"Start the app's dev server, then run the command again.",
	),
	TUNNEL_DISABLED: none(
		"Turn the tunnel on as shown in fix, then run the command again.",
	),
	TUNNEL_STATUS_UNKNOWN: doctor,
	TUNNEL_CONNECTING: wait(
		5,
		"Wait 5 seconds, then run the same command again.",
	),
	TUNNEL_ERROR: none(
		"Correct the SENLY_TUNNEL_CLOUDFLARE_* value named in why in .env, restart the dev server, then run the command again.",
	),
	COMMAND_NOT_FOUND: none(
		"Install the program named in message, then run the command again.",
	),
	AGENT_NO_CLI: none(
		"Run the command again with --agent set to an agent that has a command line, such as claude.",
	),
	AGENT_NOT_INSTALLED: none(
		"Install the agent with the command in fix, or run the command again with another --agent.",
	),
	AGENT_SHIM_UNSUPPORTED: none(
		"Run the command from WSL, or run it again with another --agent.",
	),
	UNKNOWN_AGENT: none(
		"Run the command again with --agent, or --agents for init, set only to agent ids listed in why.",
	),
	NO_AGENT: none(
		"Run the command again with --agent naming a coding agent, as shown in fix.",
	),
	NO_TASK: none("Run the command again with the task as its argument."),
	AGENT_FAILED: none(
		"Correct the agent error named in why, then run the command again.",
	),
	CHECKS_FAILED: none(
		"Run the command in fix, correct each failure it reports, then run it again until it passes.",
	),
	DATABASE_UNSUPPORTED: none(
		"Change the database option in createSenly to a supported connection, as shown in fix, then run the command again.",
	),
	DATABASE_MISSING: none(
		"Add a database option to createSenly as a pg Pool or mysql2 pool built from process.env.DATABASE_URL, set DATABASE_URL in .env, then run the command again.",
	),
	DATABASE_UNREACHABLE: none(
		"Point DATABASE_URL in .env at a running database, then run the command again.",
	),
	SECRET_REJECTED: none(
		"Set SENLY_WEBHOOK_SECRET in .env to the secret the app runs with, then run the command again.",
	),
	SECRET_MISSING: none(
		"Add SENLY_WEBHOOK_SECRET to .env with the secret the app runs with, then run the command again.",
	),
	SECRET_INVALID: none(
		"Run the command again with --secret set to the app's whsec_ secret, or set SENLY_WEBHOOK_SECRET in .env to it.",
	),
	EVENTS_UNAVAILABLE: none(
		"Restart the dev server with NODE_ENV=development, then run the command again.",
	),
	EVENTS_FAILED: doctor,
	STREAM_CLOSED: none("Start the dev server, then run the command again."),
	INVALID_FORWARD_URL: none(
		"Run the command again with --forward-to set to the http or https URL of the app's webhook route.",
	),
	EVENT_TIMEOUT: none(
		"Start the app's dev server with its Senly worker and Redis running, then run the command again.",
	),
	MIGRATION_FAILED: none(
		"Correct the database error named in why, then run migrate again; it continues from the last saved change.",
	),
	MIGRATION_RUNNING: none(
		"Wait until the other migrate run finishes, then run the command again.",
	),
	INVALID_RENAME: none(
		"Run the command again with each --rename written as old=new, naming the old table and the new table.",
	),
	RENAME_NOT_MATCHED: none(
		"Run the command again with --rename pairs that name a table the database has and the schema no longer declares, and a table the schema declares and the database lacks.",
	),
	CONFIRM_REQUIRED: none("Run the same command again with --yes."),
	DATA_LOSS_REFUSED: none(
		"Undo the billing file change that drops the tables or columns named in why, then run the command again; add --accept-data-loss only when the task is to delete that data.",
	),
	MIGRATION_BLOCKED: none(
		"Make the change described in why by hand, then run the command again.",
	),
	SETTINGS_NOT_SAVED: none(
		"Make the settings file named in why writable, then run the command again.",
	),
	API_FAILED: doctor,
	UNKNOWN_EVENT: none(
		"Run the command again with one of the events listed in why.",
	),
	PHONE_REQUIRED: none(
		"Run the command again with --phone set to an M-Pesa number in the form 07XXXXXXXX, or run trigger payment.cancelled, which needs no phone.",
	),
	INVALID_PHONE: none(
		"Run the command again with --phone in the form 07XXXXXXXX or +2547XXXXXXXX.",
	),
	APP_SECRET_MISSING: none(
		"Set SENLY_WEBHOOK_SECRET in .env to the secret the app runs with, start the app with NODE_ENV=development, then run the command again.",
	),
	PRODUCTION: none(
		"Do not run this command in production; run it again with NODE_ENV=development.",
	),
	SKILL_MISSING: none(
		"Run the command in fix to reinstall @senly/cli and write the skill file.",
	),
	BROKEN_MARKERS: none(
		"Add the missing end marker named in message, or delete the start marker, then run the command again.",
	),
	INVALID_SENLY_JSON: none(
		"Rewrite senly.json as a JSON object, or delete it, then run the command again.",
	),
	INVALID_TIME: none(
		"Run the command again with a time in a form listed in why.",
	),
	INVALID_TIMEOUT: none(
		"Run the command again with --timeout set to a number of seconds above 0.",
	),
	INVALID_LIMIT: none(
		"Run the command again with --limit set to a whole number from 1 to 100.",
	),
	INVALID_KIND: none(
		"Run the command again with --kind set to one of the kinds listed in why.",
	),
	INVALID_AMOUNT: none(
		"Run the command again with --amount set to a whole number above 0.",
	),
	TEST_CLOCK_WAIT_TIMEOUT: none(
		"Restart the dev server with the Redis in REDIS_URL or UPSTASH_REDIS_REST_URL running, then run clock list until the clock shows READY or FAILED.",
	),
	TEST_CLOCK_ADVANCE_FAILED: none(
		"Correct the cause named in why, then run the command in fix to resume the advance.",
	),
	TEST_CLOCKS_DISABLED: none(
		"Set testClocks: true in createSenly, restart the app with NODE_ENV=development, then run the command again.",
	),
	TEST_CLOCK_NOT_FOUND: none(
		"Run clock list to find the clock id, then run the command again with it.",
	),
	TEST_CLOCK_TIME_BACKWARDS: none(
		"Run the command again with a time after the clock's current time.",
	),
	TEST_CLOCK_ADVANCING: wait(
		5,
		"Wait 5 seconds, then run the same command again once clock list shows the clock READY.",
	),
	TEST_CLOCK_ADVANCE_TOO_FAR: none(
		"Run the command in fix to advance to the latest allowed time, then advance again.",
	),
	TEST_CLOCK_CUSTOMER_LIMIT: none(
		"Run clock create, then create the next customers with test_clock_id set to the new clock's id.",
	),
	TEST_CLOCK_CUSTOMER_IMMUTABLE: none(
		"Create a new customer on this test clock instead of moving the existing one.",
	),
	INVALID_TEST_CLOCK_OUTCOME: none(
		"Run the command again with one of the outcomes listed in why.",
	),
	TEST_CLOCK_ACCOUNT_NOT_ON_CLOCK: none(
		"Run the command again with --account set to an invoice number from this clock's customers.",
	),
	CANCELLED: none("Run the command in fix to start setup again."),
	UNKNOWN_PACKAGE_MANAGER: none(
		"Run the command again with --package-manager set to one listed in why.",
	),
	UNKNOWN_FRAMEWORK: none(
		"Run the command again with --framework set to one listed in why.",
	),
	UNKNOWN_DATABASE: none(
		"Run the command again with --database set to one listed in why.",
	),
	UNKNOWN_REDIS: none(
		"Run the command again with --redis set to one listed in why.",
	),
	INVALID_APP_NAME: none(
		"Run the command again with --name set to a valid npm package name.",
	),
	FRAMEWORK_NOT_SCAFFOLDED: none(
		"Run the command in fix to create a React Router app instead.",
	),
	FRAMEWORK_REQUIRED: none(
		"Run the command again with --framework, as shown in fix.",
	),
	FRAMEWORK_UNKNOWN: none(
		"Run the command again with --framework naming the app's framework.",
	),
	INSTALL_FAILED: none(
		"Run the install command in fix; the Senly files are already written.",
	),
	SCAFFOLD_TARGET_EXISTS: none(
		"Run the command again with --name set to a folder that doesn't exist yet.",
	),
	SCAFFOLD_FAILED: none(
		"Run the create command named in fix, then run init with --cwd set to the new app's folder.",
	),
	SCAFFOLD_MISSING: none(
		"Run init with --cwd set to the folder the create command made.",
	),
} satisfies Record<string, AgentGuidance>;

export type CliErrorCode = keyof typeof CLI_ERROR_AGENT;

export const isCliErrorCode = (code: string): code is CliErrorCode =>
	Object.hasOwn(CLI_ERROR_AGENT, code);
