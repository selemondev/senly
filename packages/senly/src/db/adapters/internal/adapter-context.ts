import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import type { DiscountsHelpers } from "@/core/db/adapters/internal/helpers/discounts";
import type { InvoicesHelpers } from "@/core/db/adapters/internal/helpers/invoices";
import type { MeterCreditsHelpers } from "@/core/db/adapters/internal/helpers/meter-credits";
import type { PaymentInstanceModeHelpers } from "@/core/db/adapters/internal/helpers/payment-instance-mode";
import type { ProrationHelpers } from "@/core/db/adapters/internal/helpers/proration";
import type { SubscriptionsHelpers } from "@/core/db/adapters/internal/helpers/subscriptions";
import type { TestClocksHelpers } from "@/core/db/adapters/internal/helpers/test-clocks";
import type { UsageHelpers } from "@/core/db/adapters/internal/helpers/usage";

export type AdapterContext = BaseHelpers &
	TestClocksHelpers &
	DiscountsHelpers &
	UsageHelpers &
	MeterCreditsHelpers &
	SubscriptionsHelpers &
	InvoicesHelpers &
	ProrationHelpers &
	PaymentInstanceModeHelpers;
