import { Card } from "@senly/ui/card";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import {
	eventIdSchema,
	webhookDeliveryIdSchema,
} from "../../../../src/lanes/domain/contract";
import { recordRouteForId, objectRoute } from "../events/search";
import type { ObjectRouteTo } from "../events/search";

type RelatedRecord = {
	to: ObjectRouteTo | "/events/$id" | "/webhook-deliveries/$id";
	id: string;
	objectType: string;
	/** Where the id sits in the payload: `data.invoice_id`. */
	field: string;
};

type RecordRoute = Omit<RelatedRecord, "field">;

/** Ids an event's object never carries, so the shared object routes leave them out. */
const JOB_ONLY_ROUTES = [
	{ objectType: "event", to: "/events/$id", schema: eventIdSchema },
	{
		objectType: "webhook_delivery",
		to: "/webhook-deliveries/$id",
		schema: webhookDeliveryIdSchema,
	},
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_KEY = /^(.+?)(?:_id|Id)$/;

/** Walks no deeper than any Senly payload nests, so a hostile payload cannot stall the page. */
const MAX_DEPTH = 8;

const snakeCase = (text: string): string =>
	text.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

const prefixedRoute = (id: string): RecordRoute | null => {
	const shared = recordRouteForId(id);
	if (shared !== null) return shared;
	const route = JOB_ONLY_ROUTES.find(
		(entry) => entry.schema.safeParse(id).success,
	);
	return route === undefined
		? null
		: { to: route.to, id, objectType: route.objectType };
};

/**
 * Studio record ids in a job payload, first seen first. Public ids (`cus_…`) match by prefix
 * anywhere; bare uuids match under keys such as `invoice_id`, `customerId` or `customer`, and
 * as the `id` of an object whose `type` names its record, as webhook payloads carry them.
 */
export const relatedRecords = (data: unknown): RelatedRecord[] => {
	const found = new Map<string, RelatedRecord>();
	const add = (route: RecordRoute | null, field: string): void => {
		if (route !== null && !found.has(route.id)) {
			found.set(route.id, { ...route, field });
		}
	};
	const visit = (
		value: unknown,
		key: string | null,
		field: string,
		depth: number,
	): void => {
		if (typeof value === "string") {
			const stem = key === null ? null : (ID_KEY.exec(key)?.[1] ?? key);
			add(
				prefixedRoute(value) ??
					(stem !== null && UUID.test(value)
						? objectRoute(snakeCase(stem), value)
						: null),
				field,
			);
			return;
		}
		if (depth >= MAX_DEPTH || value === null || typeof value !== "object") {
			return;
		}
		if (Array.isArray(value)) {
			value.forEach((item, index) => {
				visit(item, key, `${field}[${String(index)}]`, depth + 1);
			});
			return;
		}
		if (
			"id" in value &&
			"type" in value &&
			typeof value.id === "string" &&
			typeof value.type === "string" &&
			UUID.test(value.id)
		) {
			add(objectRoute(snakeCase(value.type), value.id), `${field}.id`);
		}
		for (const [child, item] of Object.entries(value)) {
			visit(item, child, `${field}.${child}`, depth + 1);
		}
	};
	visit(data, null, "data", 0);
	return [...found.values()];
};

const typeLabel = (objectType: string): string => {
	const text = objectType.replaceAll("_", " ");
	return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Hidden when the payload names no Studio record. */
export const RelatedRecords = ({
	data,
}: {
	data: unknown;
}): ReactElement | null => {
	const records = relatedRecords(data);
	if (records.length === 0) return null;
	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Related records</h2>
			<ul className="jobs-related">
				{records.map((record) => (
					<li key={record.id} className="jobs-related__row">
						<span className="jobs-related__type">
							{typeLabel(record.objectType)}
						</span>
						<Link
							to={record.to}
							params={{ id: record.id }}
							className="domain-field__link jobs-related__id"
							translate="no"
						>
							{record.id}
						</Link>
						<code className="jobs-related__field" translate="no">
							{record.field}
						</code>
					</li>
				))}
			</ul>
		</Card>
	);
};
