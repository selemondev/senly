export type StudioEnvironment = "development" | "test" | "production";

export type HandshakeInfo = {
	connectorVersion: string;
	protocolVersion: "1.0";
	apiVersion: string;
	appName: string;
	environment: StudioEnvironment;
	readOnly: boolean;
};

export const PROTOCOL_VERSION = "1.0" as const;

/**
 * Classify NODE_ENV. Anything unrecognised — `staging`, a typo, a label some
 * CI injected — resolves to "unknown", NOT to development: the read-only
 * default keys off this value, and a misspelled environment must never be
 * the thing that unlocks writes. Fail closed.
 *
 * An absent or blank NODE_ENV is development: that is node's own convention,
 * and it is the case a developer running `senly-studio ./src/app.ts` in their
 * own app is actually in.
 */
export const resolveEnvironment = (
	nodeEnv: string | undefined,
): StudioEnvironment | "unknown" => {
	const value = nodeEnv?.trim() ?? "";
	if (value === "") return "development";
	if (value === "development" || value === "test" || value === "production")
		return value;
	return "unknown";
};

export const buildHandshake = (input: {
	connectorVersion: string;
	apiVersion: string;
	appName: string;
	nodeEnv: string | undefined;
	readOnly: boolean;
}): HandshakeInfo => {
	const resolved = resolveEnvironment(input.nodeEnv);
	return {
		connectorVersion: input.connectorVersion,
		protocolVersion: PROTOCOL_VERSION,
		apiVersion: input.apiVersion,
		appName: input.appName,
		// The wire enum has no "unknown" member and the shell's zod schema
		// pins it (ui/src/lib/connector.ts:13-15), so an environment we
		// cannot classify is reported as the strictest one we have rather
		// than the friendliest one — consistent with the read-only value
		// resolved beside it.
		environment: resolved === "unknown" ? "production" : resolved,
		readOnly: input.readOnly,
	};
};
