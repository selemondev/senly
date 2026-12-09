import { Card } from "@senly/ui/react/card";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";
import * as z from "zod";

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
	field: string;
};

type RecordRoute = Omit<RelatedRecord, "field">;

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

const stringSchema = z.string();
const looseObjectSchema = z.looseObject({});
const typedObjectSchema = z.object({
	id: z.string(),
	type: z.string(),
});

// STRUCTURAL: walks arbitrary BullMQ job payload trees to link referenced Senly records.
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
		const text = stringSchema.safeParse(value);
		if (text.success) {
			const stem = key === null ? null : (ID_KEY.exec(key)?.[1] ?? key);
			add(
				prefixedRoute(text.data) ??
					(stem !== null && UUID.test(text.data)
						? objectRoute(snakeCase(stem), text.data)
						: null),
				field,
			);
			return;
		}
		if (depth >= MAX_DEPTH || value === null) {
			return;
		}
		if (Array.isArray(value)) {
			value.forEach((item, index) => {
				visit(item, key, `${field}[${String(index)}]`, depth + 1);
			});
			return;
		}
		const obj = looseObjectSchema.safeParse(value);
		if (!obj.success) {
			return;
		}
		const typed = typedObjectSchema.safeParse(obj.data);
		if (typed.success && UUID.test(typed.data.id)) {
			add(
				objectRoute(snakeCase(typed.data.type), typed.data.id),
				`${field}.id`,
			);
		}
		for (const [child, item] of Object.entries(obj.data)) {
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
