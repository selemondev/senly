import { createHomeLayout } from "fumapress/layouts/home";

import { Band } from "@/components/landing/kit";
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
			<meta
				property="og:image:alt"
				content="Senly Schema for PostgreSQL and MySQL"
			/>
			<meta name="twitter:title" content={TITLE} />
			<meta name="twitter:description" content={DESCRIPTION} />
			<meta
				name="twitter:image:alt"
				content="Senly Schema for PostgreSQL and MySQL"
			/>
			<SchemaHero />
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="databases"
					label="PostgreSQL and MySQL"
					title="Two databases"
					lede="One schema file generates the tables, enums and triggers for PostgreSQL and MySQL."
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
				lede="The migrate command shows every planned statement and refuses changes that lose data."
				media={media.migrations}
				link={{
					label: "Read the migrate reference",
					href: "/docs/cli/migrate",
				}}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="live-diff"
					label="Existing databases"
					title="Live database diff"
					lede="Migrate reads the tables, columns, indexes and enums of an existing database and plans only the difference."
					media={media.liveDiff}
					link={{
						label: "Read the generate reference",
						href: "/docs/cli/generate",
					}}
				/>
			</Band>
			<FeatureSection
				id="plugins"
				label="Plugins"
				title="Plugin tables"
				lede="A plugin adds its own tables to a schema and extends existing tables with columns and constraints."
				media={media.plugins}
				reverse
			/>
			<Band tone="inverse" notch="both">
				<FeatureSection
					id="row-types"
					label="TypeScript"
					title="Row types"
					lede="Every table infers a select row type and an insert row type from its columns."
					media={media.typedQueries}
				/>
			</Band>
			<SchemaClosing />
		</SchemaLayout>
	);
}

export const getConfig = async () => ({
	render: "static" as const,
	takumiOptions: {
		node: (
			<OgImage
				variant="code"
				section="Product"
				group="Schema"
				title="One schema for PostgreSQL and MySQL"
				description={DESCRIPTION}
				path="/schema"
				brands={[
					{ src: "og-logo:postgresql", label: "PostgreSQL" },
					{ src: "og-logo:mysql", label: "MySQL" },
				]}
				footerNote="Typed DDL and safe migrations"
			/>
		),
	},
});
