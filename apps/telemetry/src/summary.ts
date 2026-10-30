import type { D1Database } from "./d1";

const DAY_MS = 86_400_000;

interface Group {
	value: string | null;
	count: number;
	installs: number;
}

interface FeatureTotals {
	boots: number;
	testClocks: number;
	storage: number;
	trustedOrigins: number;
	rateLimitDisabled: number;
	queueConnection: number;
}

interface Day {
	day: string;
	events: number;
	anonymousIds: number;
	projectIds: number;
}

export async function readSummary(db: D1Database, days: number, now: number) {
	const since = new Date(now - days * DAY_MS).toISOString();

	// `installs` counts distinct anonymous ids. Positional GROUP BY keeps the `value` alias from
	// colliding with json_each's own `value` column.
	const grouped = async (value: string, filter = "", from = "events") => {
		const { results } = await db
			.prepare(
				`SELECT ${value} AS value, COUNT(*) AS count, COUNT(DISTINCT anonymous_id) AS installs
				FROM ${from} WHERE received_at >= ?1 ${filter}
				GROUP BY 1 ORDER BY 2 DESC, 1`,
			)
			.bind(since)
			.all<Group>();
		return results;
	};
	const cli = "AND event = 'cli.command'";
	const boot = "AND event = 'core.boot'";

	const [
		events,
		commands,
		packageManagers,
		databases,
		frameworks,
		runtimes,
		senlyVersions,
		plugins,
		emails,
		features,
		daily,
	] = await Promise.all([
		grouped("event"),
		grouped(
			"trim(json_extract(properties, '$.command') || ' ' || coalesce(json_extract(properties, '$.subcommand'), ''))",
			cli,
		),
		grouped("json_extract(properties, '$.packageManager')", cli),
		grouped("json_extract(properties, '$.database')"),
		grouped("json_extract(properties, '$.framework')", cli),
		grouped("runtime"),
		grouped("package_name || '@' || senly_version"),
		grouped(
			"plugin.value",
			boot,
			"events, json_each(events.properties, '$.plugins') AS plugin",
		),
		grouped("json_extract(properties, '$.features.email')", boot),
		db
			.prepare(
				`SELECT COUNT(*) AS boots,
				coalesce(sum(json_extract(properties, '$.features.testClocks')), 0) AS testClocks,
				coalesce(sum(json_extract(properties, '$.features.storage')), 0) AS storage,
				coalesce(sum(json_extract(properties, '$.features.trustedOrigins')), 0) AS trustedOrigins,
				coalesce(sum(json_extract(properties, '$.features.rateLimitDisabled')), 0) AS rateLimitDisabled,
				coalesce(sum(json_extract(properties, '$.features.queueConnection')), 0) AS queueConnection
				FROM events WHERE received_at >= ?1 ${boot}`,
			)
			.bind(since)
			.all<FeatureTotals>(),
		db
			.prepare(
				`SELECT substr(received_at, 1, 10) AS day, COUNT(*) AS events,
				COUNT(DISTINCT anonymous_id) AS anonymousIds, COUNT(DISTINCT project_id) AS projectIds
				FROM events WHERE received_at >= ?1
				GROUP BY 1 ORDER BY 1`,
			)
			.bind(since)
			.all<Day>(),
	]);

	return {
		days,
		since,
		events,
		commands,
		packageManagers,
		databases,
		frameworks,
		runtimes,
		senlyVersions,
		plugins,
		features: { ...features.results[0], email: emails },
		daily: daily.results,
	};
}
