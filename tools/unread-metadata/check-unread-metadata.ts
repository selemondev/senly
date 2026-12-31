import { resolve } from "node:path";

import {
	type AllowedProperty,
	findUnreadProperties,
} from "./unread-properties.ts";

const root = resolve(import.meta.dirname, "../..");

const types = {
	"packages/senly/src/types/db/db.interface.ts": [
		"DBFieldAttribute",
		"DBFieldAttributeConfig",
		"SenlyDBSchema",
	],
	"packages/senly/src/api/utils/openapi.ts": [
		"SenlyOpenAPI",
		"SenlyOpenAPIResponse",
		"SenlyOpenAPIMediaType",
	],
	"packages/senly/src/plugins/types.ts": [
		"SenlyPlugin",
		"SenlyPluginEventDefinition",
		"SenlyPluginErrorDefinition",
		"SenlyPluginJobDefinition",
		"SenlyPluginMiddlewareMount",
	],
	"packages/senly/src/plugins/link.ts": ["ResolvedSenlyPlugin"],
	"packages/provider/src/configuration/catalog.ts": [
		"CatalogEntry",
		"CatalogNetwork",
		"CatalogVariable",
		"CatalogPeer",
		"CatalogAsset",
		"VariableGroup",
		"NetworkDirectoryEntry",
		"ProviderDescription",
	],
} satisfies Record<string, string[]>;

const untypedOpenApi =
	"generate.ts reads endpoint metadata.openapi as untyped JSON, so its reads resolve to no declared type";
const copiedResponse =
	"generate.ts copies each declared response into the OpenAPI document whole";
const resolvedPlugin =
	"@senly/core exports ResolvedSenlyPlugin; resolveSenlyPlugins returns it to callers";
const providerDescription =
	"describeProviders() in @senly/core returns it to callers";

const allowed: AllowedProperty[] = [
	{ property: "SenlyOpenAPI.parameters", reason: untypedOpenApi },
	{ property: "SenlyOpenAPI.requestBody", reason: untypedOpenApi },
	{ property: "SenlyOpenAPI.requestBodyExample", reason: untypedOpenApi },
	{ property: "SenlyOpenAPI.responses", reason: untypedOpenApi },
	{ property: "SenlyOpenAPIResponse.headers", reason: copiedResponse },
	{ property: "SenlyOpenAPIResponse.content", reason: copiedResponse },
	{ property: "SenlyOpenAPIMediaType.schema", reason: copiedResponse },
	{ property: "SenlyOpenAPIMediaType.example", reason: copiedResponse },
	{ property: "ResolvedSenlyPlugin.version", reason: resolvedPlugin },
	{ property: "ResolvedSenlyPlugin.serverEndpoints", reason: resolvedPlugin },
	{ property: "ResolvedSenlyPlugin.events", reason: resolvedPlugin },
	{ property: "ProviderDescription.key", reason: providerDescription },
	{ property: "ProviderDescription.name", reason: providerDescription },
	{ property: "ProviderDescription.variables", reason: providerDescription },
	{
		property: "ProviderDescription.networks.assets",
		reason: providerDescription,
	},
	{
		property: "ProviderDescription.browserTransports",
		reason: providerDescription,
	},
	{ property: "ProviderDescription.packages", reason: providerDescription },
	{
		property: "ProviderDescription.networks.receivingAccountVariable",
		reason: providerDescription,
	},
	{
		property: "VariableGroup.name",
		reason: "PROVIDER_CATALOG in @senly/provider/catalog exposes it to callers",
	},
];

const started = performance.now();
const report = findUnreadProperties({
	root,
	tsconfig: resolve(import.meta.dirname, "tsconfig.json"),
	types,
	allowed,
});
const seconds = ((performance.now() - started) / 1000).toFixed(1);

for (const { file, line, property } of report.unread) {
	console.error(
		`${file}:${line} ${property} is written but nothing reads it. Read it, delete it, or allow it in tools/unread-metadata/check-unread-metadata.ts with the reason its reader is invisible.`,
	);
}
for (const { property } of report.unmatchedAllowances) {
	console.error(
		`${property} is allowed in tools/unread-metadata/check-unread-metadata.ts, but no checked type declares it. Remove the allowance.`,
	);
}
console.log(
	`Checked ${Object.values(types).flat().length} metadata types in ${seconds}s.`,
);
if (report.unread.length > 0 || report.unmatchedAllowances.length > 0) {
	process.exitCode = 1;
}
