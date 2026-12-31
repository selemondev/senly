import { SenlyError } from "@senly/errors";
import { EventsEnum } from "@senly/shared";

import { inspectPluginCallbackIntake } from "./callback-intake";
import { type SenlyPluginGraph, usesEventDelivery } from "./collect";
import {
	BUILTIN_USAGE_ALERT_CHANNELS,
	isPluginId,
	MAX_DELIVERY_PLUGIN_ID_LENGTH,
} from "./id";
import type { SenlyPluginTableDefinition } from "./types";

const CORE_NAMESPACE_KEYS = new Set([
	"agents",
	"customers",
	"customerBalanceTransactions",
	"checkout",
	"products",
	"benefits",
	"benefitGrants",
	"benefitsPortal",
	"licenseKeys",
	"discounts",
	"subscriptions",
	"subscriptionItems",
	"prices",
	"paymentMethods",
	"invoices",
	"invoiceItems",
	"pay",
	"paymentIntents",
	"refunds",
	"payouts",
	"accountBalance",
	"latestAccountBalance",
	"creditNotes",
	"providers",
	"webhooks",
	"webhookDeliveries",
	"providerCallbacks",
	"events",
	"logs",
	"meters",
	"meterEvents",
	"usageRecords",
	"usageAlerts",
	"testClocks",
	"reports",
	"ledgerBalances",
	"ledgerEntries",
	"ledgerFindings",
	"customerPortal",
	"subscriptionSchedules",
	"paymentLinks",
	"paymentReceipts",
	"operatorApprovals",
	"x402Payments",
	"openapi",
	"metadata",
]);

const RESERVED_BILLING_NAMESPACE_KEYS = new Set([
	...CORE_NAMESPACE_KEYS,
	"handler",
	"close",
	"options",
	"logger",
	"then",
	...Object.getOwnPropertyNames(Object.prototype),
]);

const getSchemaTableName = (
	key: string,
	value: SenlyPluginTableDefinition,
): string => {
	if ("name" in value && value.name !== undefined) return value.name;
	if ("modelName" in value && value.modelName !== undefined) {
		return value.modelName;
	}
	return key;
};

export const validatePluginGraph = (
	graph: SenlyPluginGraph,
	coreTableNames: ReadonlySet<string>,
	coreCallbackPaths: ReadonlySet<string> = new Set(),
): void => {
	const diagnostics: string[] = [];
	const seenIds = new Set<string>();
	const seenNamespaces = new Set<string>();
	const tableOwners = new Map<string, string>();
	const eventOwners = new Map<string, string>();
	const coreEventNames = new Set<string>(Object.values(EventsEnum));

	for (const node of graph.nodes) {
		const { plugin, namespace } = node;

		if (!isPluginId(plugin.id)) {
			diagnostics.push(
				`[${plugin.id}] Invalid plugin id. Expected lowercase package-style characters only.`,
			);
		}

		if (
			plugin.id.length > MAX_DELIVERY_PLUGIN_ID_LENGTH &&
			(plugin.usageAlert ||
				Object.keys(plugin.hooks ?? {}).some((name) =>
					usesEventDelivery(plugin, name),
				))
		) {
			diagnostics.push(
				`[${plugin.id}] Plugin IDs stored with deliveries must fit in ${MAX_DELIVERY_PLUGIN_ID_LENGTH} characters.`,
			);
		}

		if (plugin.usageAlert !== undefined) {
			if (BUILTIN_USAGE_ALERT_CHANNELS.some((id) => plugin.id === id)) {
				diagnostics.push(
					`[${plugin.id}] This usage alert channel belongs to Senly.`,
				);
			}
			if (!(plugin.usageAlert instanceof Function)) {
				diagnostics.push(`[${plugin.id}] usageAlert must be a function.`);
			}
			if (
				plugin.usageAlertCancelled !== undefined &&
				!(plugin.usageAlertCancelled instanceof Function)
			) {
				diagnostics.push(
					`[${plugin.id}] usageAlertCancelled must be a function.`,
				);
			}
		}

		if (seenIds.has(plugin.id)) {
			diagnostics.push(`[${plugin.id}] Duplicate plugin id is not allowed.`);
		}
		seenIds.add(plugin.id);

		if (!namespace) {
			diagnostics.push(
				`[${plugin.id}] Could not derive a namespace from the plugin id.`,
			);
		} else if (
			seenNamespaces.has(namespace) ||
			RESERVED_BILLING_NAMESPACE_KEYS.has(namespace)
		) {
			diagnostics.push(
				`[${plugin.id}] Namespace '${namespace}' conflicts with an existing namespace.`,
			);
		} else {
			seenNamespaces.add(namespace);
		}

		for (const [key, table] of Object.entries(node.schema.tables ?? {})) {
			const tableName = getSchemaTableName(key, table);

			if (coreTableNames.has(tableName)) {
				diagnostics.push(
					`[${plugin.id}] Table '${tableName}' conflicts with a core table.`,
				);
				continue;
			}

			const owner = tableOwners.get(tableName);
			if (owner) {
				diagnostics.push(
					`[${plugin.id}] Table '${tableName}' already belongs to plugin '${owner}'.`,
				);
				continue;
			}

			tableOwners.set(tableName, plugin.id);
		}

		for (const definition of Object.values(node.events)) {
			const eventName = definition.name;

			if (coreEventNames.has(eventName)) {
				diagnostics.push(
					`[${plugin.id}] Event '${eventName}' conflicts with a core event.`,
				);
				continue;
			}

			const owner = eventOwners.get(eventName);
			if (owner) {
				diagnostics.push(
					`[${plugin.id}] Event '${eventName}' already belongs to plugin '${owner}'.`,
				);
				continue;
			}

			eventOwners.set(eventName, plugin.id);
		}
	}

	const { diagnostics: callbackDiagnostics } = inspectPluginCallbackIntake(
		graph.nodes.map((node) => node.plugin),
		{ coreCallbackPaths },
	);
	diagnostics.push(...callbackDiagnostics);

	const lineTaxOwners = graph.nodes
		.filter((node) => node.plugin.calculateLineTax)
		.map((node) => node.plugin.id);
	if (lineTaxOwners.length > 1) {
		diagnostics.push(
			`calculateLineTax is provided by more than one plugin (${lineTaxOwners.join(", ")}); at most one plugin may provide it. Combine the taxes in one plugin: https://senly.dev/docs/tax#tax-plugins`,
		);
	}

	if (diagnostics.length > 0) {
		throw new SenlyError(
			`Plugin validation failed with ${diagnostics.length} error(s):\n${diagnostics
				.map((diagnostic) => `  - ${diagnostic}`)
				.join("\n")}`,
		);
	}
};
