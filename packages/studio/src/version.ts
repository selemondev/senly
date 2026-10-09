import packageJson from "../package.json" with { type: "json" };

export const CONNECTOR_VERSION: string = packageJson.version;
