import { cn } from "../landing/kit/cn";

const marks = {
	Daraja: "/logos/daraja.png",
	Stripe: "/logos/stripe.svg",
	Bachs: "/logos/bachs.svg",
	Flutterwave: "/logos/flutterwave.png",
	Tron: "tron",
	TRON: "tron",
	Solana: "solana",
	EVM: "ethereum-color",
	Ethereum: "ethereum-color",
	Base: "base",
	Arbitrum: "arbitrum",
	Optimism: "optimism",
	Polygon: "polygon",
	USDC: "usdc",
	USDT: "usdt",
	"M-PESA": "mpesa",
	x402: "/logos/x402.png",
	PostgreSQL: "postgresql",
	MySQL: "mysql-icon",
	Drizzle: "/logos/drizzle.svg",
	Kysely: "/logos/kysely.svg",
	Redis: "redis",
	ioredis: "redis",
	Upstash: "upstash-icon",
	Resend: "resend-icon",
	Sendy: "/logos/sendy.svg",
	SendGrid: "sendgrid-icon",
	Postmark: "/logos/postmark.svg",
	Nodemailer: "/logos/nodemailer.png",
	MailerSend: "/logos/mailersend.svg",
	"Amazon SES": "aws-ses",
	S3: "aws-s3",
	OpenTelemetry: "opentelemetry-icon",
	MQTT: "mqtt",
	MCP: "mcp",
	OpenAPI: "openapi-icon",
	"Better Auth": "better-auth",
	Cloudflare: "cloudflare-icon",
	WhatsApp: "whatsapp-icon",
	Telegram: "telegram",
	Discord: "discord-icon",
	GitHub: "github-icon",
	Slack: "slack-icon",
	TypeScript: "typescript-icon",
	React: "react",
	Vue: "vue",
	Svelte: "svelte-icon",
	Nuxt: "nuxt-icon",
};

export type Brand = keyof typeof marks;

export const brandNames = Object.keys(marks);
const brandPattern = new RegExp(`\\b(${brandNames.join("|")})\\b`, "g");

function isBrand(name: string): name is Brand {
	return Object.hasOwn(marks, name);
}

export function BrandLogo({ name }: { name: Brand }) {
	const mark = marks[name];
	return (
		<img
			alt=""
			aria-hidden="true"
			src={mark.startsWith("/") ? mark : `/logos/sidebar/${mark}.svg`}
			className={cn(
				"inline-block size-[1em] shrink-0 object-contain align-[-0.13em]",
				name === "M-PESA" && "w-[2.5em]",
			)}
		/>
	);
}

export function renderBrandText(text: string, seen = new Set<Brand>()) {
	return text.split(brandPattern).map((part) => {
		if (!isBrand(part) || seen.has(part)) return part;
		seen.add(part);
		return (
			<span className="not-prose whitespace-nowrap [&>img]:mr-1" key={part}>
				<BrandLogo name={part} />
				{part}
			</span>
		);
	});
}
