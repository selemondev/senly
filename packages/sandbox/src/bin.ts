#!/usr/bin/env node
import { parseArgs } from "node:util";

import { SANDBOX_PASSKEY, SANDBOX_SHORTCODE } from "./sandbox";
import { TEST_PHONE_NUMBERS } from "./scenarios";
import { DEFAULT_PORT, serve } from "./server";

const { values } = parseArgs({
	options: {
		port: { type: "string", default: String(DEFAULT_PORT) },
		host: { type: "string", default: "127.0.0.1" },
	},
});

const server = await serve({ port: Number(values.port), host: values.host });

const lines = [
	`@senly/sandbox listening on ${server.url}`,
	"",
	"  M-PESA Daraja:",
	`    DARAJA_API_URL=${server.url}`,
	"    DARAJA_CONSUMER_KEY / DARAJA_CONSUMER_SECRET: any non-empty pair",
	`    DARAJA_BUSINESS_SHORT_CODE=${SANDBOX_SHORTCODE}`,
	`    DARAJA_PASS_KEY=${SANDBOX_PASSKEY}`,
	"",
	"  Stablecoins (zero-dependency local RPC):",
	`    SENLY_EVM_LOCAL_RPC_URLS=${server.url}/evm`,
	`    SENLY_SOLANA_LOCAL_RPC_URLS=${server.url}/solana`,
	`    SENLY_TRON_NILE_API_URL=${server.url}/tron`,
	"",
	`  Pending prompts: GET ${server.url}/sandbox/prompts`,
	`  Request log:     GET ${server.url}/sandbox/requests`,
	"",
	"  Test phone numbers:",
	...TEST_PHONE_NUMBERS.map(
		(entry) =>
			`    ${entry.phone}  ${entry.scenario.padEnd(20)} ${entry.summary}`,
	),
	`    ${"any other".padEnd(12)}  ${"default".padEnd(20)} Paid after a short delay.`,
];
console.log(lines.join("\n"));

const stop = () => {
	void server.close().then(() => process.exit(0));
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
