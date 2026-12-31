import { RuleTester } from "oxlint/plugins-dev";

import { optionalPeerImportRule } from "./optional-peer-import.ts";

const tester = new RuleTester({
	languageOptions: { parserOptions: { lang: "ts" } },
});
tester.run("senly/optional-peer-import", optionalPeerImportRule, {
	valid: [
		'import type { Pool } from "pg";',
		'type Client = import("viem").Client;',
		'const driver = await importPeer("mysql2");',
		'import { types } from "pg-types";',
	],
	invalid: [
		'import "viem";',
		'export * from "@solana/kit";',
		'const redis = require("ioredis");',
		'const mysql = import("mysql2/promise");',
		"const pg = import(`drizzle-orm/node-postgres`);",
	].map((code) => ({ code, errors: [{ messageId: "lazy" }] })),
});
