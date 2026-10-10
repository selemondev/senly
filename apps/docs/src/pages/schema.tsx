import { createHomeLayout } from "fumapress/layouts/home";

import { Band } from "@/components/landing/kit";
import { ScrollbarWidth } from "@/components/landing/kit/scrollbar-width";
import { buildSchemaMedia } from "@/components/schema/media/build-media";
import { SchemaClosing } from "@/components/schema/sections/closing";
import { SCHEMA_LEDE, SchemaHero } from "@/components/schema/sections/hero";
import { HomeContainer } from "@/components/site/home-container";
import { OgImage } from "@/components/site/og-image";
import { FeatureSection } from "@/components/studio/sections/feature";

const TITLE = "Senly Schema";
const DESCRIPTION = SCHEMA_LEDE;

const SchemaLayout = createHomeLayout({
	layoutProps: { slots: { container: HomeContainer } },
});

export default async function SchemaPage() {
	const media = await buildSchemaMedia();
	return (
		<SchemaLayout>
			<title>{TITLE}</title>
			<meta name="description" content={DESCRIPTION} />
			<meta property="og:title" content={TITLE} />
			<meta property="og:description" content={DESCRIPTION} />
			<ScrollbarWidth />
			<SchemaHero />
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="databases"
					label="PostgreSQL and MySQL"
					title="Two databases"
					lede="One schema file generates the tables, enums and triggers for PostgreSQL and MySQL."
					points={[
						"Creates enum types on PostgreSQL and enum columns on MySQL.",
						"Locks immutable tables and frozen rows with triggers on both databases.",
						"Rejects tables that would behave differently on each database.",
					]}
					media={media.databases}
					link={{
						label: "Edit a schema in the playground",
						href: "#playground",
					}}
				/>
			</Band>
			<FeatureSection
				id="migrations"
				label="Migrate"
				title="Safe migrations"
				lede="The migrate command lists every planned statement and holds back changes that lose data."
				points={[
					"Groups the planned statements by table.",
					"Holds back dropped columns, lossy type changes and newly required columns.",
					"Applies held-back changes only with --accept-data-loss.",
				]}
				media={media.migrations}
				link={{
					label: "Read the migrate reference",
					href: "/docs/cli#migrate",
				}}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="live-diff"
					label="Existing databases"
					title="Live database diff"
					lede="Migrate reads the tables, columns, indexes and enums of an existing database and plans only the difference."
					points={[
						"Reads databases through a pg pool, a mysql2 pool or Kysely.",
						"Reports a database that already matches the schema.",
						"Writes the same plan to a SQL file with generate.",
					]}
					media={media.liveDiff}
					link={{
						label: "Read the generate reference",
						href: "/docs/cli#generate",
					}}
				/>
			</Band>
			<FeatureSection
				id="plugins"
				label="Plugins"
				title="Plugin tables"
				lede="A plugin adds its own tables to a schema and extends existing tables with columns and constraints."
				points={[
					"Adds tables with their keys, indexes and foreign keys.",
					"Orders plugins by their declared dependencies.",
					"Rejects duplicate plugin names and dependency cycles.",
				]}
				media={media.plugins}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="row-types"
					label="TypeScript"
					title="Row types"
					lede="Every table infers a select row type and an insert row type from its columns."
					points={[
						"Maps each column to its TypeScript type, null included.",
						"Makes nullable, defaulted and generated columns optional on insert.",
						"Types enum columns as their values and JSON columns as their declared shape.",
					]}
					media={media.typedQueries}
				/>
			</Band>
			<SchemaClosing />
		</SchemaLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: { node: <OgImage title={TITLE} description={DESCRIPTION} /> },
});
