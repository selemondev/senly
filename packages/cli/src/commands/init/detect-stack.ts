import type { DatabaseId, RedisId } from "./stack";

const POSTGRES_PACKAGES = ["pg", "postgres", "@neondatabase/serverless"];
const MYSQL_PACKAGES = ["mysql2"];

const hasAny = (
	dependencies: Record<string, string>,
	names: readonly string[],
): boolean => names.some((name) => Object.hasOwn(dependencies, name));

const databaseFromUrl = (url: string | undefined): DatabaseId | null => {
	const scheme = url?.trim().toLowerCase();
	if (!scheme) return null;
	if (scheme.startsWith("postgres://") || scheme.startsWith("postgresql://"))
		return "postgres";
	if (scheme.startsWith("mysql://")) return "mysql";
	return null;
};

/** Guesses the app's database from its drivers, falling back to the URL scheme when they are ambiguous. */
export const detectDatabase = (input: {
	dependencies: Record<string, string>;
	databaseUrl?: string;
}): DatabaseId | null => {
	const postgres = hasAny(input.dependencies, POSTGRES_PACKAGES);
	const mysql = hasAny(input.dependencies, MYSQL_PACKAGES);
	if (postgres && !mysql) return "postgres";
	if (mysql && !postgres) return "mysql";
	return databaseFromUrl(input.databaseUrl);
};

/** Guesses the app's Redis client. Upstash wins when both are installed: its setup also uses ioredis for the job queue. */
export const detectRedis = (
	dependencies: Record<string, string>,
): RedisId | null => {
	if (Object.hasOwn(dependencies, "@upstash/redis")) return "upstash";
	if (Object.hasOwn(dependencies, "ioredis")) return "ioredis";
	return null;
};
