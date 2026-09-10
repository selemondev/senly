import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageJson: unknown = JSON.parse(
	readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), "../package.json"),
		"utf8",
	),
);

// SAFETY: package.json is repo-authored JSON; only the version field is read
// through this view, and an absent field falls back to "0.0.0" below.
const { version } = packageJson as { version?: string };

export const CONNECTOR_VERSION = version ?? "0.0.0";
