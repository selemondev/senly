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
	internal_error: doctor,
	invalid_arguments: none(
		"Run the command in fix to list the accepted arguments, then run the command again with valid ones.",
	),
	invalid_version: none(
		"Run the command again with --from and --to written as major.minor.patch.",
	),
	core_not_found: none(
		"Install @senly/core in the app, or pass --from with the version the code is written for, then run the command again.",
	),
	unknown_option: none(
		"Run the command again without the flag named in message; the command in fix lists the accepted flags.",
	),
	config_not_found: none(
		"Pass the billing file with --config, or run init to create one, then run the command again.",
	),
	paybill_url_invalid: none(
		"Set baseURL in createSenly or SENLY_URL in .env to the deployed https address named in why, then run the command again.",
	),
	paybill_registration_failed: none(
		"Correct the M-PESA error named in why, such as the DARAJA_* values in .env, then run the command again.",
	),
	invalid_config: none(
		"Correct the error named in why in the billing file, then run the command again.",
	),
	env_not_decrypted: none(
		"Run the command again behind dotenvx run --, or install @dotenvx/dotenvx in the app with the DOTENV_PRIVATE_KEY for each env file named in message available to it.",
	),
	missing_url: none(
		"Run the command again with --url set to the app's address, or set SENLY_URL in .env.",
	),
	invalid_url: none(
		"Run the command again with --url set to a full address such as http://localhost:3000.",
	),
	app_not_local: none(
		"Run the command again with --url set to the dev server on this machine; add --allow-remote only when the task is to write test records to the app named in why.",
	),
	app_unreachable: none(
		"Start the app's dev server, then run the command again.",
	),
	tunnel_disabled: none(
		"Turn the tunnel on as shown in fix, then run the command again.",
	),
	tunnel_status_unknown: doctor,
	tunnel_connecting: wait(
		5,
		"Wait 5 seconds, then run the same command again.",
	),
	tunnel_error: none(
		"Correct the SENLY_TUNNEL_CLOUDFLARE_* value named in why in .env, restart the dev server, then run the command again.",
	),
	command_not_found: none(
		"Install the program named in message, then run the command again.",
	),
	agent_no_cli: none(
		"Run the command again with --agent set to an agent that has a command line, such as claude.",
	),
	agent_not_installed: none(
		"Install the agent with the command in fix, or run the command again with another --agent.",
	),
	agent_shim_unsupported: none(
		"Run the command from WSL, or run it again with another --agent.",
	),
	unknown_agent: none(
		"Run the command again with --agent set only to agent ids listed in why.",
	),
	missing_agent: none(
		"Run the command again with --agent naming a coding agent, as shown in fix.",
	),
	missing_task: none("Run the command again with the task as its argument."),
	agent_failed: none(
		"Correct the agent error named in why, then run the command again.",
	),
	checks_failed: none(
		"Run the command in fix, correct each failure it reports, then run it again until it passes.",
	),
	database_unsupported: none(
		"Change the database option in createSenly to a supported connection, as shown in fix, then run the command again.",
	),
	database_missing: none(
		"Add a database option to createSenly as a pg Pool or mysql2 pool built from process.env.DATABASE_URL, set DATABASE_URL in .env, then run the command again.",
	),
	database_unreachable: none(
		"Point DATABASE_URL in .env at a running database, then run the command again.",
	),
	secret_rejected: none(
		"Set SENLY_WEBHOOK_SECRET in .env to the secret the app runs with, then run the command again.",
	),
	missing_secret: none(
		"Add SENLY_WEBHOOK_SECRET to .env with the secret the app runs with, then run the command again.",
	),
	invalid_secret: none(
		"Run the command again with --secret set to the app's whsec_ secret, or set SENLY_WEBHOOK_SECRET in .env to it.",
	),
	events_unavailable: none(
		"Restart the dev server with NODE_ENV=development, then run the command again.",
	),
	events_failed: doctor,
	stream_closed: none("Start the dev server, then run the command again."),
	timeout: none(
		"Start the app's dev server with its Senly worker and Redis running, then run the command again.",
	),
	migration_failed: none(
		"Correct the database error named in why, then run migrate again; it continues from the last saved change.",
	),
	migration_running: none(
		"Wait until the other migrate run finishes, then run the command again.",
	),
	migration_step_out_of_order: none(
		"Create the tables of the steps named in rows, or restore them from a backup, then run migrate again.",
	),
	mpesa_account_missing: none(
		"Set DARAJA_BUSINESS_SHORT_CODE in .env to the shortcode the existing payments went to, or set DARAJA_TRANSACTION_TYPE to till and DARAJA_TILL_NUMBER to the till number, then run migrate again.",
	),
	invalid_rename: none(
		"Run the command again with each --rename written as old=new, naming the old table and the new table.",
	),
	rename_not_matched: none(
		"Run the command again with --rename pairs that name a table the database has and the schema no longer declares, and a table the schema declares and the database lacks.",
	),
	confirmation_required: none("Run the same command again with --yes."),
	migration_blocked: none(
		"Make the change described in why by hand, then run the command again.",
	),
	settings_not_saved: none(
		"Make the settings file named in why writable, then run the command again.",
	),
	api_error: doctor,
	unknown_event: none(
		"Run the command again with one of the events listed in why.",
	),
	missing_phone: none(
		"Run the command again with --phone set to an M-Pesa number in the form 07XXXXXXXX, or run trigger payment.cancelled, which needs no phone.",
	),
	invalid_phone: none(
		"Run the command again with --phone in the form 07XXXXXXXX, 2547XXXXXXXX or +2547XXXXXXXX.",
	),
	app_secret_missing: none(
		"Set SENLY_WEBHOOK_SECRET in .env to the secret the app runs with, start the app with NODE_ENV=development, then run the command again.",
	),
	production_app: none(
		"Do not run this command in production; run it again with NODE_ENV=development.",
	),
	skill_missing: none(
		"Run the command in fix to reinstall @senly/cli and write the skill file.",
	),
	broken_markers: none(
		"Add the missing end marker named in message, or delete the start marker, then run the command again.",
	),
	invalid_time: none(
		"Run the command again with a time in a form listed in why.",
	),
	invalid_duration: none(
		"Run the command again with --timeout set to a number of seconds above 0.",
	),
	invalid_limit: none(
		"Run the command again with --limit set to a whole number from 1 to 100.",
	),
	invalid_kind: none(
		"Run the command again with --kind set to one of the kinds listed in why.",
	),
	invalid_amount: none(
		"Run the command again with --amount set to a whole number above 0.",
	),
	test_clock_advance_failed: none(
		"Correct the cause named in why, then run the command in fix to resume the advance.",
	),
	test_clocks_disabled: none(
		"Set testClocks: true in createSenly, restart the app with NODE_ENV=development, then run the command again.",
	),
	test_clock_not_found: none(
		"Run clocks list to find the clock id, then run the command again with it.",
	),
	test_clock_time_backwards: none(
		"Run the command again with a time after the clock's current time.",
	),
	test_clock_advancing: wait(
		5,
		"Wait 5 seconds, then run the same command again once clocks list shows the clock READY.",
	),
	test_clock_advance_too_far: none(
		"Run the command in fix to advance to the latest allowed time, then advance again.",
	),
	test_clock_no_next_event: none(
		"Create a subscription on the clock, or run the command in fix to advance by time.",
	),
	test_clock_customer_limit: none(
		"Run clocks create, then create the next customers with test_clock_id set to the new clock's id.",
	),
	test_clock_customer_immutable: none(
		"Create a new customer on this test clock instead of moving the existing one.",
	),
	invalid_test_clock_outcome: none(
		"Run the command again with one of the outcomes listed in why.",
	),
	test_clock_account_not_on_clock: none(
		"Run the command again with --account set to an invoice number from this clock's customers.",
	),
	timeout_required: none(
		"Run the command in fix, which sets --timeout, so the command stops by itself.",
	),
	canceled: none(
		"Run the command in fix to check the work that may continue, or run the original command again.",
	),
	hangup: none(
		"Run the command in fix to check the work that may continue, or run the original command again.",
	),
	terminated: none(
		"Run the command in fix to check the work that may continue, or run the original command again.",
	),
	unknown_package_manager: none(
		"Run the command again with --package-manager set to one listed in why.",
	),
	unknown_framework: none(
		"Run the command again with --framework set to one listed in why.",
	),
	unknown_dialect: none(
		"Run the command again with --dialect set to one listed in why.",
	),
	unknown_redis: none(
		"Run the command again with --redis set to one listed in why.",
	),
	invalid_app_name: none(
		"Run the command again with --name set to a valid npm package name.",
	),
	framework_not_scaffolded: none(
		"Run the command in fix to create a React Router app instead.",
	),
	missing_framework: none(
		"Run the command again with --framework, as shown in fix.",
	),
	install_failed: none(
		"Run the install command in fix; the Senly files are already written.",
	),
	file_exists: none(
		"Run the command again with --name set to a folder that doesn't exist yet.",
	),
	scaffold_failed: none(
		"Run the create command named in fix, then run init with --cwd set to the new app's folder.",
	),
	scaffold_missing: none(
		"Run init with --cwd set to the folder the create command made.",
	),
	unknown_command: none(
		"Run the command in fix to list the available commands, then run the command again with a listed one.",
	),
	unknown_shell: none("Run the command again with bash, zsh or fish."),
	unknown_runtime: none(
		"Run the command again with --runtime set to node or bun.",
	),
	runtime_not_found: none(
		"Install the runtime named in message, or run the command again with --runtime node.",
	),
	missing_timeout: none(
		"Run the command again with --timeout set to a duration such as 2m.",
	),
	missing_input: none(
		"Run the command again with the option named in message.",
	),
	effects_changed: none(
		"Run the command in fix to read the new changes, then run it again with the new --effects-digest.",
	),
	network_error: wait(5, "Wait 5 seconds, then run the same command again."),
	unknown_outcome: none(
		"Check the work with the command in fix before running the command again.",
	),
	spawn_failed: none(
		"Correct the error named in why, then run the command again.",
	),
	version_mismatch: none(
		"Run the command in fix, which pins the CLI to the app's Senly version.",
	),
} satisfies Record<string, AgentGuidance>;

export type Reason = keyof typeof CLI_ERROR_AGENT;

export const isReason = (code: string): code is Reason =>
	Object.hasOwn(CLI_ERROR_AGENT, code);
