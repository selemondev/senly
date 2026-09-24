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
 * Classify NODE_ENV. Anything unrecognised resolves to "unknown", NOT to
 * development, so a misspelled environment can never unlock writes. An
 * absent or blank NODE_ENV is development, per node's own convention.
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
		// The wire enum has no "unknown" member, so an environment we cannot
		// classify is reported as the strictest one we have, consistent with
		// the read-only value resolved beside it.
		environment: resolved === "unknown" ? "production" : resolved,
		readOnly: input.readOnly,
	};
};
