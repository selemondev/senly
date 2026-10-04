import { Section } from "@/components/landing/kit";

import { BillingDemo } from "./demo";
import { CircleCheckIcon } from "./icons";

const OUT_OF_THE_BOX = [
	"Sell one-time purchases",
	"Run subscriptions that renew themselves",
	"Bill for exactly what was used",
	"Price per seat as teams grow",
];

function OutOfTheBox() {
	return (
		<div className="mt-2 flex flex-col items-start gap-4">
			<p className="text-base text-fd-muted-foreground md:text-lg">
				Here’s what you can do out of the box:
			</p>
			<ul className="flex flex-col gap-2.5">
				{OUT_OF_THE_BOX.map((item) => (
					<li
						key={item}
						className="flex items-center gap-3 text-base text-fd-muted-foreground md:text-lg"
					>
						<CircleCheckIcon className="size-4" />
						{item}
					</li>
				))}
			</ul>
			<a
				href="/docs"
				className="group mt-2 -mb-1 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-fd-foreground underline-offset-4 hover:underline focus-visible:underline"
			>
				Read the quickstart
				<svg
					aria-hidden="true"
					viewBox="0 0 8 8"
					className="size-2 text-fd-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
					fill="currentColor"
				>
					<path d="M1.5 0.75v6.5L7 4z" />
				</svg>
			</a>
		</div>
	);
}

export function Billing() {
	return (
		<Section
			id="billing"
			label="Billing"
			title="Charge any way you like"
			lede="One API for one-time payments, subscriptions, usage and seats. Create a checkout in one call and know the moment your customer has paid."
			actionSlot={<OutOfTheBox />}
			wide
			compose={(header) => (
				<div className="grid items-center gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
					{header}
					<BillingDemo />
				</div>
			)}
		/>
	);
}
