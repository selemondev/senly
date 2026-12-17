import type {
	CustomerPortalAccess,
	CustomerPortalAccount,
	CustomerPortalAgentOrder,
	CustomerPortalSeats,
	CustomerPortalUsageAlert,
} from "@senly/billing-core";

export const demoAccess: CustomerPortalAccess = {
	licenseKeys: [
		{
			id: "lk_desktop",
			name: "Acme Desktop",
			key: "ACME-7F3K-••••-Q2LM",
			copyValue: "ACME-7F3K-9WXD-Q2LM",
			activations: 2,
			activationLimit: 3,
		},
	],
	downloads: [
		{
			id: "file_win",
			name: "Acme Desktop 4.2 for Windows",
			detail: "acme-desktop-4.2.exe · 84 MB",
			href: "#acme-desktop-4.2.exe",
		},
		{
			id: "file_mac",
			name: "Acme Desktop 4.2 for macOS",
			detail: "acme-desktop-4.2.dmg · 91 MB",
			href: "#acme-desktop-4.2.dmg",
		},
	],
	communities: [
		{
			id: "discord",
			provider: "discord",
			name: "Acme Members on Discord",
			account: "wanjiku_k",
		},
		{
			id: "github",
			provider: "github",
			name: "Acme SDK on GitHub",
			detail: "Read access to acme/sdk-private",
			connectUrl: "#connect-github",
		},
	],
};

export const demoAgentOrders: CustomerPortalAgentOrder[] = [
	{
		id: "ago_seats",
		agentName: "Procurement bot",
		description: "3 extra seats",
		amount: "KES 2,700.00",
		status: "requires_approval",
		date: "6 Dec 2026",
		limit: "KES 2,000.00",
		approveBy: "7 Dec 2026",
	},
	{
		id: "ago_credits",
		agentName: "Procurement bot",
		description: "KES 1,200.00 in credits",
		amount: "KES 1,200.00",
		status: "completed",
		date: "3 Dec 2026",
	},
	{
		id: "ago_research",
		agentName: "Research assistant",
		description: "50 API requests",
		amount: "USD 3.10",
		status: "completed",
		date: "1 Dec 2026",
	},
];

export const demoSeats: CustomerPortalSeats = {
	total: 5,
	holders: [
		{
			id: "seat_owner",
			name: "Wanjiku Kamau",
			detail: "wanjiku@example.com · owner",
			removable: false,
		},
		{ id: "seat_brian", name: "brian@example.com", detail: "Added 2 Nov 2026" },
		{ id: "seat_amina", name: "amina@example.com", detail: "Added 2 Nov 2026" },
		{
			id: "seat_joseph",
			name: "joseph@example.com",
			detail: "Added 20 Nov 2026",
		},
	],
};

export const demoUsageAlerts: CustomerPortalUsageAlert[] = [
	{ id: "ua_api_80", meterId: "mtr_fixture_api", percent: 80 },
];

export const demoAccount: CustomerPortalAccount = {
	firstName: "Wanjiku",
	lastName: "Kamau",
	email: "wanjiku@example.com",
	phone: "+254 712 345 678",
};
