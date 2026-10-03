import { CodeWindow, CommandChip, Section } from "@/components/landing/kit";
import { snippets } from "@/lib/snippets";

import { WebhooksTimeline } from "./webhooks-timeline";

export function Webhooks() {
	return (
		<Section
			id="webhooks"
			label="Webhooks"
			title="Every change, delivered."
			lede="Signed events for payments, invoices and subscriptions. Verify in one call and replay any delivery."
			actionSlot={
				<CommandChip
					command="bun add @senly/webhooks"
					label="Copy install command"
				/>
			}
		>
			<div className="relative isolate overflow-hidden sm:rounded-2xl sm:border sm:border-fd-border sm:bg-fd-card/50 sm:p-4 sm:shadow-[inset_0_1px_0_rgb(255_255_255/0.05)] lg:p-6">
				<div
					aria-hidden="true"
					className="absolute inset-0 -z-10 text-fd-foreground/[0.07] [background-image:radial-gradient(currentColor_1px,transparent_1px)] [background-size:18px_18px] [mask-image:radial-gradient(ellipse_at_70%_40%,black,transparent_75%)]"
				/>
				<div
					aria-hidden="true"
					className="absolute top-[-20%] right-[-10%] -z-10 size-[min(36rem,90vw)] rounded-full bg-[radial-gradient(closest-side,rgb(255_88_0/0.14),transparent)]"
				/>
				<div className="flex flex-col gap-3 sm:gap-6 xl:grid xl:grid-cols-[auto_minmax(0,1fr)] xl:items-center">
					<div className="min-w-0">
						<CodeWindow
							label="Webhook handler"
							files={[{ name: "webhook.ts", code: snippets.webhook }]}
							highlightLines={[4, 5, 6]}
						/>
					</div>
					<div className="relative z-10 min-w-0">
						<WebhooksTimeline />
					</div>
				</div>
			</div>
		</Section>
	);
}
