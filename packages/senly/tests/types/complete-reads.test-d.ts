import { meteredLineAmount } from "@/core/db/adapters/internal/usage-math";
import type { AdapterOperations, CompleteRows } from "@/core/db/hooks";
import type {
	PriceWithCurrencyOptions,
	ResolvedTiers,
} from "@/core/prices/currency-options";
import type { DbPrice, DbPriceTier } from "@/core/types/db/schema/db";

declare const db: AdapterOperations;
declare const price: DbPrice;
declare const tiers: ResolvedTiers;
declare const catalog: PriceWithCurrencyOptions;

const window = { limit: 100 };
const page = await db.findMany("price_tiers", [], window);
const all = await db.findAll("price_tiers");
const prefix = tiers.slice(0, 100);

meteredLineAmount(price, 12, tiers);
// @ts-expect-error A window requires an explicit size.
db.findMany("subscription_seats", []);
// @ts-expect-error A variable cannot smuggle a limit into a full read.
db.findAll("price_tiers", [], window);
// @ts-expect-error A full read cannot skip rows.
db.findAll("price_tiers", [], { offset: 5 });
// @ts-expect-error Projected rows cannot stand in for full rows.
db.findAll("price_tiers", [], { select: ["id"] });
// @ts-expect-error A page does not prove that the query was exhausted.
page satisfies CompleteRows<DbPriceTier>;
// @ts-expect-error A price requires the full schedule.
prefix satisfies PriceWithCurrencyOptions["tiers"];
// @ts-expect-error Slicing a schedule removes its completeness guarantee.
meteredLineAmount(price, 12, prefix);
// @ts-expect-error Unresolved base tiers cannot be used for another currency.
meteredLineAmount(price, 12, catalog.tiers);
// @ts-expect-error A schedule cannot change after pricing.
tiers[0]!.unit_amount = 1;
// @ts-expect-error Removing rows invalidates the completeness guarantee.
all.splice(1);
