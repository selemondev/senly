import type { ComponentType } from "react";

import type { RouteId, ViewProps } from "../types";
import { CustomersView } from "../views/customers";
import { EventsView } from "../views/events";
import { InvoicesView } from "../views/invoices";
import { LogsView } from "../views/logs";
import { SqlView } from "../views/sql";
import { SubscriptionsView } from "../views/subscriptions";
import { TablesView } from "../views/tables";
import { UsageView } from "../views/usage";
import { WebhooksView } from "../views/webhooks";

export const VIEWS: Record<RouteId, ComponentType<ViewProps>> = {
	customers: CustomersView,
	subscriptions: SubscriptionsView,
	invoices: InvoicesView,
	usage: UsageView,
	events: EventsView,
	webhooks: WebhooksView,
	logs: LogsView,
	tables: TablesView,
	sql: SqlView,
};
