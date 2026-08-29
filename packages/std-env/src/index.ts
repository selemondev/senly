export { getColorDepth } from "./color-depth.js";
export type { EnvObject } from "./env.js";
export {
	ENV,
	env,
	getBooleanEnvVar,
	getEnvVar,
	isDevelopment,
	isProduction,
	isProductionEnv,
	isTest,
	nodeENV,
} from "./env.js";

export type Environment = Readonly<Record<string, string | undefined>>;
