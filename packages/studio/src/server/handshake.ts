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

/** Blank NODE_ENV is development; anything unrecognised is "unknown", so a typo never unlocks writes. */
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
		// The wire enum has no "unknown", so report the strictest one, matching readOnly.
		environment: resolved === "unknown" ? "production" : resolved,
		readOnly: input.readOnly,
	};
};
