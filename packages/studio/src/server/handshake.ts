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

export const buildHandshake = (input: {
	connectorVersion: string;
	apiVersion: string;
	appName: string;
	nodeEnv: string | undefined;
	readOnly: boolean;
}): HandshakeInfo => ({
	connectorVersion: input.connectorVersion,
	protocolVersion: PROTOCOL_VERSION,
	apiVersion: input.apiVersion,
	appName: input.appName,
	environment:
		input.nodeEnv === "production"
			? "production"
			: input.nodeEnv === "test"
				? "test"
				: "development",
	readOnly: input.readOnly,
});
