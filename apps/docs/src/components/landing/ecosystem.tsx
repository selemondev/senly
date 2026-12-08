import { EcosystemLogo, LOGO_PALETTES, type LogoId } from "./ecosystem-logos";
import { EcosystemTileGrid } from "./ecosystem-tile";
import { ChapterHeader } from "./kit";

interface Tile {
	id: LogoId;
	name: string;
}

const PLUGINS: Tile[] = [
	{ id: "betterAuth", name: "Better Auth" },
	{ id: "github", name: "GitHub" },
	{ id: "discord", name: "Discord" },
	{ id: "slack", name: "Slack" },
	{ id: "cloudflare", name: "Cloudflare Tunnel" },
	{ id: "custom", name: "Your plugin" },
];

const EMAIL_PROVIDERS: Tile[] = [
	{ id: "resend", name: "Resend" },
	{ id: "postmark", name: "Postmark" },
	{ id: "sendgrid", name: "SendGrid" },
	{ id: "ses", name: "Amazon SES" },
	{ id: "mailersend", name: "MailerSend" },
	{ id: "nodemailer", name: "Nodemailer" },
];

function TileGrid({ label, tiles }: { label: string; tiles: Tile[] }) {
	return (
		<EcosystemTileGrid>
			<ul
				aria-label={label}
				className="relative grid grid-cols-2 border-t border-l border-fd-border outline outline-1 -outline-offset-1 outline-fd-border sm:grid-cols-3"
			>
				{tiles.map((tile) => (
					<li key={tile.id} className="flex border-r border-b border-fd-border">
						<a
							href="/docs"
							data-tile
							data-palette={LOGO_PALETTES[tile.id]}
							className="group flex h-32 w-full flex-col items-center justify-center gap-3 px-3 text-center text-fd-foreground outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand sm:h-38"
						>
							<EcosystemLogo
								id={tile.id}
								className="h-10 w-16 transition-[translate] duration-300 motion-reduce:transition-none sm:h-11 sm:w-[4.5rem] [@media(hover:hover)]:motion-safe:translate-y-4 group-hover:translate-y-0 group-focus-visible:translate-y-0"
							/>
							<span className="text-sm leading-tight font-medium text-balance transition-opacity duration-300 motion-reduce:transition-none [@media(hover:hover)]:motion-safe:opacity-0 group-hover:opacity-100 group-hover:delay-75 group-focus-visible:opacity-100">
								{tile.name}
							</span>
						</a>
					</li>
				))}
			</ul>
		</EcosystemTileGrid>
	);
}

export function Ecosystem() {
	return (
		<section
			id="ecosystem"
			aria-labelledby="ecosystem-plugins-title ecosystem-email-title"
			className="py-12 md:py-24"
		>
			<div className="mx-auto grid max-w-7xl gap-16 lg:grid-cols-2 lg:grid-rows-[auto_auto] lg:gap-x-16 lg:gap-y-12">
				<div className="flex min-w-0 flex-col gap-10 md:gap-12 lg:row-span-2 lg:grid lg:grid-rows-subgrid">
					<ChapterHeader
						id="ecosystem-plugins"
						label="Plugins"
						title="Extend billing with plugins"
						lede="Connect Better Auth sign-in, grant GitHub, Discord, or Slack access when payment clears, or write your own plugin."
						action={{
							label: "Explore plugins",
							href: "/docs/plugins",
						}}
					/>
					<TileGrid label="Plugins" tiles={PLUGINS} />
				</div>
				<div className="flex min-w-0 flex-col gap-10 md:gap-12 lg:row-span-2 lg:grid lg:grid-rows-subgrid">
					<ChapterHeader
						id="ecosystem-email"
						label="Email"
						title="Send through your own email provider"
						lede="Deliver invoices, renewal reminders, and failed-payment notices with Resend, Postmark, SendGrid, Amazon SES, MailerSend, or Nodemailer."
						action={{ label: "Configure email", href: "/docs/services/email" }}
					/>
					<TileGrid label="Email providers" tiles={EMAIL_PROVIDERS} />
				</div>
			</div>
		</section>
	);
}
