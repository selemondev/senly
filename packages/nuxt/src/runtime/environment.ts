import { getEnvVar } from "@senly/std-env";

export function connectionUrl(name: "DATABASE_URL" | "REDIS_URL"): string {
	const value = getEnvVar(name);
	if (!value?.trim())
		throw new Error(`Senly requires ${name} in the server environment.`);
	return value;
}
