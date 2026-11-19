export type StudioEnvironment = "development" | "test" | "production";

export type HandshakeInfo = {
	connectorVersion: string;
	protocolVersion: "1.0";
	apiVersion: string;
	appName: string;
	environment: StudioEnvironment;
	readOnly: boolean;
	testClocks: boolean;
	billingTimeZone: string;
};

export const PROTOCOL_VERSION = "1.0" as const;

export const resolveEnvironment = (
	nodeEnv: string | undefined,
): StudioEnvironment | "unknown" => {
	const value = nodeEnv;
	if (value === "dev") return "development";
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
	testClocks: boolean;
	billingTimeZone: string;
}): HandshakeInfo => {
	const resolved = resolveEnvironment(input.nodeEnv);
	return {
		connectorVersion: input.connectorVersion,
		protocolVersion: PROTOCOL_VERSION,
		apiVersion: input.apiVersion,
		appName: input.appName,
		environment: resolved === "unknown" ? "production" : resolved,
		readOnly: input.readOnly,
		testClocks: input.testClocks,
		billingTimeZone: input.billingTimeZone,
	};
};

export class StudioEnvironmentError extends Error {}

export const refuseOutsideDevelopment = (nodeEnv: string | undefined): void => {
	if (resolveEnvironment(nodeEnv) === "development") return;
	throw new StudioEnvironmentError(
		`Senly Studio runs only in development. NODE_ENV is ${nodeEnv === undefined ? "unset" : `'${nodeEnv}'`}; set NODE_ENV=development to start Studio.`,
	);
};
