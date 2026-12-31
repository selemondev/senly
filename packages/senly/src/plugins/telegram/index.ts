import { BenefitGrantStatus } from "@senly/shared";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { createSenlyEndpoint } from "@/core/init";
import {
	defineSenlyJob,
	defineSenlyPlugin,
	retryUsageAlert,
	type SenlyPluginContext,
} from "@/core/plugins";
import { resolveUsageAlertRecipient } from "@/core/plugins/usage-alert-retry";
import { unrecoverableError } from "@/core/queue/bullmq";
import { publishedCurrencySchema } from "@/core/schemas/versions/2026-12-27/api/published-currency";

import {
	emitChatCheckoutPrompted,
	createAndPayInvoiceForPhone,
	createCorePaymentLink,
	normalizeChatPhoneNumber,
} from "../chat-checkout";
import { publishChatEvent, retryChatEvent } from "../chat-events";
import { createTelegramBotClient, TelegramBotApiError } from "./client";
import {
	generateLinkToken,
	hashLinkToken,
	verifyTelegramInitData,
	verifyTelegramWebhookSecret,
} from "./crypto";
import { telegramErrors } from "./errors";
import { telegramEvents } from "./events";
import { telegramTables } from "./schema";
import {
	autoLinkTelegramCustomer,
	consumeTelegramLinkToken,
	createTelegramLinkToken,
	deleteBenefitChannel,
	deleteTelegramLinkByCustomer,
	findBenefitChannelByBenefitId,
	findChannelGrantByBenefitGrantId,
	findChannelGrantById,
	findChannelGrantByInviteUrl,
	findPendingChannelGrantsByCustomer,
	findTelegramLinkByCustomer,
	findTelegramLinkByUser,
	hasOtherActiveGrantForCustomerChat,
	listBenefitChannels,
	listChannelGrants,
	recordInboundUpdateOnce,
	updateChannelGrant,
	updateTelegramLinkPhone,
	upsertBenefitChannel,
	upsertChannelGrant,
	upsertTelegramCustomerLink,
} from "./store";
import {
	loadTelegramEnvCredentials,
	resolveTelegramOptions,
	type TelegramBotClient,
	type TelegramChannelGrant,
	type TelegramBotUser,
	type TelegramInlineKeyboardButton,
	type TelegramPluginOptions,
} from "./types";

export { createTelegramBotClient, TelegramBotApiError } from "./client";
export {
	generateLinkToken,
	hashLinkToken,
	signTelegramInitData,
	verifyTelegramInitData,
	verifyTelegramWebhookSecret,
} from "./crypto";
export { telegramErrors } from "./errors";
export { telegramEvents } from "./events";
export {
	telegramBenefitChannelsSchema,
	telegramChannelGrantsSchema,
	telegramCustomerLinksSchema,
	telegramInboundUpdatesSchema,
	telegramLinkTokensSchema,
	telegramTables,
} from "./schema";
export {
	loadTelegramEnvCredentials,
	resolveTelegramOptions,
	TELEGRAM_ERROR_CODES,
	type TelegramBotClient,
	type TelegramBotUser,
	type TelegramChannelBinding,
	type TelegramChannelGrant,
	type TelegramChatInfo,
	type TelegramChatMemberInfo,
	type TelegramCheckoutItem,
	type TelegramClient,
	type TelegramCustomerLink,
	type TelegramEnvCredentials,
	type TelegramErrorCode,
	type TelegramGrantStatus,
	type TelegramInlineKeyboardButton,
	type TelegramInlineKeyboardMarkup,
	type TelegramPluginOptions,
	type TelegramWebhookEvents,
} from "./types";

export const TELEGRAM_JOB_GRANT_CHANNEL = "grantChannelAccess";
export const TELEGRAM_JOB_REVOKE_CHANNEL = "revokeChannelAccess";
export const TELEGRAM_JOB_SEND_MESSAGE = "sendBotMessage";

interface GrantChannelJobPayload {
	grantId: string;
}

interface RevokeChannelJobPayload {
	grantId: string;
	removeMember: boolean;
}

interface SendBotMessageJobPayload {
	chatId: string;
	text: string;
}

const checkoutItemSchema = z.object({
	priceId: z.string().trim().min(1),
	quantity: z.number().int().min(1).optional(),
});

const grantStatusSchema = z.enum([
	"pending_link",
	"invited",
	"joined",
	"revoked",
	"failed",
]);

const telegramUserIdSchema = z.int().positive().max(0xffffffffff);
const telegramUserSchema = z.object({
	id: telegramUserIdSchema,
	username: z.string().optional(),
});

const telegramUpdateSchema = z.object({
	update_id: z.number().int(),
	message: z
		.object({
			message_id: z.number().int().optional(),
			from: telegramUserSchema.optional(),
			chat: z.object({ id: z.number().int() }).optional(),
			text: z.string().optional(),
			contact: z
				.object({
					phone_number: z.string(),
					user_id: z.number().int().optional(),
				})
				.optional(),
		})
		.optional(),
	chat_member: z
		.object({
			chat: z.object({ id: z.number().int() }),
			new_chat_member: z.object({
				user: telegramUserSchema,
				status: z.string(),
			}),
			invite_link: z
				.object({
					invite_link: z.string(),
				})
				.optional(),
		})
		.optional(),
});

const JOINED_MEMBER_STATUSES = new Set([
	"member",
	"administrator",
	"creator",
	"restricted",
]);

const parseStartToken = (text: string | undefined): string | null => {
	if (!text) return null;
	const match = /^\/start(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9_-]{8,128})$/.exec(
		text.trim(),
	);
	return match?.[1] ?? null;
};

const parseNumericUserId = (raw: string | null | undefined): number | null => {
	if (!raw) return null;
	const parsed = Number(raw);
	return String(parsed) === raw &&
		telegramUserIdSchema.safeParse(parsed).success
		? parsed
		: null;
};

export const telegram = (options: TelegramPluginOptions = {}) => {
	const resolvedOptions = resolveTelegramOptions(options);
	const botClient: TelegramBotClient =
		options.client ?? createTelegramBotClient();

	let cachedCredentials: ReturnType<typeof loadTelegramEnvCredentials> | null =
		null;
	let cachedBotUser: TelegramBotUser | null = null;

	const getCredentials = () => {
		if (!cachedCredentials) {
			cachedCredentials = loadTelegramEnvCredentials();
		}
		return cachedCredentials;
	};

	const getBotUser = async (): Promise<TelegramBotUser> => {
		if (!cachedBotUser) {
			const creds = getCredentials();
			cachedBotUser = await botClient.getMe({ botToken: creds.botToken });
		}
		return cachedBotUser;
	};

	const getBotUsername = async (): Promise<string> => {
		const creds = getCredentials();
		if (creds.botUsername) return creds.botUsername;
		const me = await getBotUser();
		if (!me.username) {
			throw telegramErrors.botApiError({
				message:
					"Telegram bot username could not be determined from TELEGRAM_BOT_USERNAME or getMe().",
			});
		}
		return me.username;
	};

	const now = () => realClock.now();

	const enqueuePendingGrantsForCustomer = async (
		ctx: SenlyPluginContext,
		customerId: string,
		telegramUserId: string,
		at: Date,
	): Promise<void> => {
		const pending = await findPendingChannelGrantsByCustomer(
			ctx.adapter,
			customerId,
		);
		for (const grant of pending) {
			if (
				!(await updateChannelGrant(
					ctx.adapter,
					grant.id,
					{ telegramUserId },
					at,
					grant,
				))
			)
				continue;
			await ctx.jobs.enqueue<GrantChannelJobPayload>(
				TELEGRAM_JOB_GRANT_CHANNEL,
				{ grantId: grant.id },
				{
					jobId: `tg-grant-${grant.benefitGrantId}`,
					removeOnComplete: true,
					attempts: 5,
					backoff: { type: "exponential", delay: 5_000 },
				},
			);
		}
	};

	const enqueueBotMessage = async (
		ctx: SenlyPluginContext,
		chatId: string,
		text: string,
		jobId: string,
	): Promise<void> => {
		await ctx.jobs.enqueue<SendBotMessageJobPayload>(
			TELEGRAM_JOB_SEND_MESSAGE,
			{ chatId, text },
			{
				jobId,
				attempts: 5,
				backoff: { type: "exponential", delay: 3_000 },
			},
		);
	};

	const revokeInviteBestEffort = async (
		botToken: string,
		chatId: string,
		inviteUrl: string,
	): Promise<void> => {
		try {
			await botClient.revokeChatInviteLink({ botToken, chatId, inviteUrl });
		} catch (error) {
			if (error instanceof TelegramBotApiError && !error.retryable) {
				return;
			}
			throw error;
		}
	};

	// A concurrent invitation can change both status and URL. Claim the exact
	// version being revoked, and let the caller clean up that version's invite.
	const claimRemoval = async (
		ctx: SenlyPluginContext,
		initial: TelegramChannelGrant,
		beforeRevoke?: (grant: TelegramChannelGrant) => Promise<void>,
	) => {
		let current: TelegramChannelGrant | null = initial;
		while (current && current.status !== "revoked") {
			await beforeRevoke?.(current);
			if (
				await updateChannelGrant(
					ctx.adapter,
					current.id,
					beforeRevoke
						? { status: "revoked", failureReason: null }
						: {
								status: "failed",
								failureReason: "Channel access removal is unconfirmed.",
								inviteUrl:
									current.status === "joined" ? null : current.inviteUrl,
							},
					now(),
					current,
				)
			)
				return current;
			current = await findChannelGrantById(ctx.adapter, initial.id);
		}
		return null;
	};

	const kickMemberIfAllowed = async (
		ctx: SenlyPluginContext,
		input: {
			botToken: string;
			grantId: string;
			customerId: string;
			chatId: string;
			telegramUserId: string | null;
		},
	): Promise<boolean> => {
		const numericUserId = parseNumericUserId(input.telegramUserId);
		if (numericUserId === null) return false;

		const hasOtherActive = await hasOtherActiveGrantForCustomerChat(
			ctx.adapter,
			input.customerId,
			input.chatId,
			input.grantId,
		);
		if (hasOtherActive) return false;

		await botClient.banChatMember({
			botToken: input.botToken,
			chatId: input.chatId,
			userId: numericUserId,
		});
		await botClient.unbanChatMember({
			botToken: input.botToken,
			chatId: input.chatId,
			userId: numericUserId,
			onlyIfBanned: true,
		});
		return true;
	};

	return defineSenlyPlugin({
		id: "telegram",
		version: "1.0.0",
		namespace: "telegram",
		schema: { tables: telegramTables },
		events: telegramEvents,
		errors: telegramErrors,

		init: () => {
			getCredentials();
		},

		usageAlert: async ({ customerId, text, signal }, ctx) => {
			const link = await resolveUsageAlertRecipient(signal, () =>
				findTelegramLinkByCustomer(ctx.adapter, customerId),
			);
			if (!link || link.customerId !== customerId) return;
			if (parseNumericUserId(link.telegramUserId) === null) return;
			try {
				await botClient.sendMessage({
					botToken: getCredentials().botToken,
					chatId: link.telegramUserId,
					text,
					signal,
					disableLinkPreview: true,
				});
			} catch (error) {
				if (
					error instanceof TelegramBotApiError &&
					(error.status === 429 || error.errorCode === 429)
				)
					throw retryUsageAlert(error.retryAfterMs);
				throw error;
			}
		},

		benefitHookDelivery: "event",
		hooks: {
			onBenefitGranted: async (event, ctx) => {
				const binding = await findBenefitChannelByBenefitId(
					ctx.adapter,
					event.benefitId,
				);
				if (!binding) return;

				const at = now();
				const link = await findTelegramLinkByCustomer(
					ctx.adapter,
					event.customerId,
				);
				const grant = await upsertChannelGrant(
					ctx.adapter,
					{
						benefitGrantId: event.benefitGrantId,
						benefitId: event.benefitId,
						customerId: event.customerId,
						chatId: binding.chatId,
						telegramUserId: link?.telegramUserId ?? null,
						status: "pending_link",
					},
					at,
				);

				if (link && grant.status === "pending_link") {
					await ctx.jobs.enqueue<GrantChannelJobPayload>(
						TELEGRAM_JOB_GRANT_CHANNEL,
						{ grantId: grant.id },
						{
							jobId: `tg-grant-${event.benefitGrantId}`,
							attempts: 5,
							backoff: { type: "exponential", delay: 5_000 },
						},
					);
				}
			},

			onBenefitRevoked: async (event, ctx) => {
				const grant = await findChannelGrantByBenefitGrantId(
					ctx.adapter,
					event.benefitGrantId,
				);
				if (!grant) return;

				const binding = await findBenefitChannelByBenefitId(
					ctx.adapter,
					event.benefitId,
				);
				const removeMember =
					binding?.removeOnRevoke ?? resolvedOptions.removeOnRevoke;

				await ctx.jobs.enqueue<RevokeChannelJobPayload>(
					TELEGRAM_JOB_REVOKE_CHANNEL,
					{ grantId: grant.id, removeMember },
					{
						jobId: `tg-revoke-${event.benefitGrantId}`,
						attempts: 5,
						backoff: { type: "exponential", delay: 5_000 },
					},
				);
			},
		},

		jobs: () => ({
			retryChatEvent,
			[TELEGRAM_JOB_GRANT_CHANNEL]: defineSenlyJob<GrantChannelJobPayload>({
				handler: async ({ grantId }, jobCtx) => {
					const grant = await findChannelGrantById(jobCtx.adapter, grantId);
					if (!grant || grant.status !== "pending_link") return;
					const billingGrant =
						await jobCtx.internalAdapter.findBenefitGrantById(
							grant.benefitGrantId,
						);
					if (billingGrant?.status !== BenefitGrantStatus.GRANTED) return;

					const link = await findTelegramLinkByCustomer(
						jobCtx.adapter,
						grant.customerId,
					);
					const telegramUserId = grant.telegramUserId ?? link?.telegramUserId;
					if (!telegramUserId) {
						return;
					}

					const creds = getCredentials();
					const at = now();
					const expireDate =
						Math.floor(at.getTime() / 1000) +
						resolvedOptions.inviteExpireSeconds;
					const expiresAt = new Date(expireDate * 1000);

					let createdInviteUrl: string | null = null;
					let sending = false;
					try {
						if (grant.inviteUrl) {
							await revokeInviteBestEffort(
								creds.botToken,
								grant.chatId,
								grant.inviteUrl,
							);
						}

						const { inviteUrl } = await botClient.createChatInviteLink({
							botToken: creds.botToken,
							chatId: grant.chatId,
							memberLimit: 1,
							expireDate,
							name: `senly:${grant.customerId.slice(0, 24)}`,
						});
						createdInviteUrl = inviteUrl;

						const invited = await updateChannelGrant(
							jobCtx.adapter,
							grant.id,
							{
								telegramUserId,
								inviteUrl,
								status: "invited",
								failureReason: null,
								expiresAt,
							},
							at,
							grant,
						);
						if (!invited) {
							await revokeInviteBestEffort(
								creds.botToken,
								grant.chatId,
								inviteUrl,
							);
							return;
						}
						sending = true;
						await botClient.sendMessage({
							botToken: creds.botToken,
							chatId: telegramUserId,
							text: `Your private access is ready. Join here (single-use link): ${inviteUrl}`,
						});

						sending = false;
						await publishChatEvent(
							jobCtx,
							telegramEvents.memberInvited.name,
							{
								grantId: grant.id,
								benefitGrantId: grant.benefitGrantId,
								customerId: grant.customerId,
								chatId: grant.chatId,
								telegramUserId,
							},
							{
								objectType: "telegram_channel_grant",
								objectId: grant.id,
								idempotencyKey: `tg:invited:${grant.id}`,
							},
						);
					} catch (error) {
						if (error instanceof TelegramBotApiError && !error.retryable) {
							if (createdInviteUrl) {
								await revokeInviteBestEffort(
									creds.botToken,
									grant.chatId,
									createdInviteUrl,
								).catch(() => {});
							}
							await updateChannelGrant(
								jobCtx.adapter,
								grant.id,
								{
									inviteUrl: createdInviteUrl ? null : grant.inviteUrl,
									status: "failed",
									failureReason: error.message,
								},
								now(),
								createdInviteUrl
									? { status: "invited", inviteUrl: createdInviteUrl }
									: grant,
							);
							throw unrecoverableError(error.message);
						}
						if (sending && createdInviteUrl) {
							// A final failed attempt may have no successor to clean up the link.
							let remaining: string | null = createdInviteUrl;
							try {
								await botClient.revokeChatInviteLink({
									botToken: creds.botToken,
									chatId: grant.chatId,
									inviteUrl: createdInviteUrl,
								});
								remaining = null;
							} catch {
								// Retain the URL for cleanup on the next attempt.
							}
							await updateChannelGrant(
								jobCtx.adapter,
								grant.id,
								{
									status: "pending_link",
									inviteUrl: remaining,
									expiresAt: remaining ? expiresAt : null,
								},
								now(),
								{ status: "invited", inviteUrl: createdInviteUrl },
							);
						}
						throw error;
					}
				},
			}),

			[TELEGRAM_JOB_REVOKE_CHANNEL]: defineSenlyJob<RevokeChannelJobPayload>({
				handler: async ({ grantId, removeMember }, jobCtx) => {
					const initial = await findChannelGrantById(jobCtx.adapter, grantId);
					if (!initial) return;
					const billingGrant =
						await jobCtx.internalAdapter.findBenefitGrantById(
							initial.benefitGrantId,
						);
					if (billingGrant?.status === BenefitGrantStatus.GRANTED) return;
					const creds = getCredentials();
					// Exclude the grant from overlap checks while removal is in
					// progress. A restarted job must still be able to finish it.
					const grant = await claimRemoval(jobCtx, initial);
					if (!grant) return;
					let kicked = false;
					try {
						if (grant.inviteUrl && grant.status !== "joined") {
							await botClient.revokeChatInviteLink({
								botToken: creds.botToken,
								chatId: grant.chatId,
								inviteUrl: grant.inviteUrl,
							});
							await updateChannelGrant(
								jobCtx.adapter,
								grant.id,
								{ inviteUrl: null },
								now(),
							);
						}
						if (removeMember) {
							const link = grant.telegramUserId
								? null
								: await findTelegramLinkByCustomer(
										jobCtx.adapter,
										grant.customerId,
									);
							const targetUserId =
								grant.telegramUserId ?? link?.telegramUserId ?? null;
							kicked = await kickMemberIfAllowed(jobCtx, {
								botToken: creds.botToken,
								grantId: grant.id,
								customerId: grant.customerId,
								chatId: grant.chatId,
								telegramUserId: targetUserId,
							});
						}

						await jobCtx.events.emit(
							telegramEvents.memberRevoked.name,
							{
								grantId: grant.id,
								benefitGrantId: grant.benefitGrantId,
								customerId: grant.customerId,
								chatId: grant.chatId,
								telegramUserId: grant.telegramUserId,
								kicked,
							},
							{
								objectType: "telegram_channel_grant",
								objectId: grant.id,
								idempotencyKey: `tg:revoked:${grant.id}`,
							},
						);
						await updateChannelGrant(
							jobCtx.adapter,
							grant.id,
							{ status: "revoked", failureReason: null },
							now(),
						);
					} catch (error) {
						const reason =
							error instanceof Error ? error.message : String(error);
						await updateChannelGrant(
							jobCtx.adapter,
							grant.id,
							{
								status: "failed",
								failureReason: (
									"Channel access removal failed: " + reason
								).slice(0, 500),
							},
							now(),
						);
						if (error instanceof TelegramBotApiError && !error.retryable)
							throw unrecoverableError(error.message);
						throw error;
					}
				},
			}),

			[TELEGRAM_JOB_SEND_MESSAGE]: defineSenlyJob<SendBotMessageJobPayload>({
				handler: async ({ chatId, text }) => {
					const creds = getCredentials();
					try {
						await botClient.sendMessage({
							botToken: creds.botToken,
							chatId,
							text,
						});
					} catch (error) {
						if (error instanceof TelegramBotApiError && !error.retryable) {
							throw unrecoverableError(error.message);
						}
						throw error;
					}
				},
			}),
		}),

		endpoints: (ctx) => {
			const webhookRateLimit = ctx.rateLimit({
				max: 240,
				window: 60,
				key: "plugin:telegram:webhook",
			});

			return {
				channels: {
					bind: createSenlyEndpoint(
						"/telegram/channels",
						{
							method: "POST",
							body: z.object({
								benefitId: z.string().trim().min(1),
								chatId: z.string().trim().min(1),
								removeOnRevoke: z.boolean().optional(),
							}),
						},
						async ({ body }) => {
							const benefit = await ctx.internalAdapter.findBenefitById(
								body.benefitId,
							);
							if (!benefit) {
								throw telegramErrors.benefitNotFound();
							}

							const creds = getCredentials();
							const me = await getBotUser();

							let member: Awaited<
								ReturnType<TelegramBotClient["getChatMember"]>
							>;
							let chat: Awaited<ReturnType<TelegramBotClient["getChat"]>>;
							try {
								member = await botClient.getChatMember({
									botToken: creds.botToken,
									chatId: body.chatId,
									userId: me.id,
								});
								chat = await botClient.getChat({
									botToken: creds.botToken,
									chatId: body.chatId,
								});
							} catch (error) {
								if (error instanceof TelegramBotApiError) {
									if (error.status === 400 || error.status === 403) {
										throw telegramErrors.botNotAdmin({
											message: error.message,
										});
									}
									throw telegramErrors.botApiError({
										message: error.message,
									});
								}
								throw error;
							}

							const effectiveRemoveOnRevoke =
								body.removeOnRevoke ?? resolvedOptions.removeOnRevoke;
							const isCreator = member.status === "creator";
							const isAdmin = member.status === "administrator";
							const canInvite = isCreator || member.can_invite_users === true;
							const canRestrict =
								!effectiveRemoveOnRevoke ||
								isCreator ||
								member.can_restrict_members === true;

							if ((!isCreator && !isAdmin) || !canInvite || !canRestrict) {
								throw telegramErrors.botNotAdmin();
							}

							return upsertBenefitChannel(
								ctx.adapter,
								{
									benefitId: body.benefitId,
									chatId: body.chatId,
									title: chat.title ?? null,
									removeOnRevoke: body.removeOnRevoke ?? null,
								},
								now(),
							);
						},
					),

					unbind: createSenlyEndpoint(
						"/telegram/channels/unbind",
						{
							method: "POST",
							body: z.object({
								benefitId: z.string().trim().min(1),
							}),
						},
						async ({ body }) => {
							const unbound = await deleteBenefitChannel(
								ctx.adapter,
								body.benefitId,
							);
							return { unbound };
						},
					),

					list: createSenlyEndpoint(
						"/telegram/channels",
						{ method: "GET" },
						async () => {
							const data = await listBenefitChannels(ctx.adapter);
							return { data };
						},
					),
				},

				links: {
					createLinkToken: createSenlyEndpoint(
						"/telegram/links/token",
						{
							method: "POST",
							body: z.object({
								customerId: z.string().trim().min(1),
							}),
						},
						async ({ body }) => {
							const rawToken = generateLinkToken();
							const tokenHash = hashLinkToken(rawToken);
							const at = now();
							const expiresAtDate = new Date(
								at.getTime() + resolvedOptions.linkTokenTtlSeconds * 1000,
							);
							const { expiresAt } = await createTelegramLinkToken(
								ctx.adapter,
								{
									tokenHash,
									customerId: body.customerId,
									expiresAt: expiresAtDate,
								},
								at,
							);
							const username = await getBotUsername();
							return {
								deepLink: `https://t.me/${username}?start=${rawToken}`,
								expiresAt,
							};
						},
					),

					findByCustomer: createSenlyEndpoint(
						"/telegram/links/by-customer",
						{
							method: "GET",
							query: z.object({
								customerId: z.string().trim().min(1),
							}),
						},
						async ({ query }) =>
							findTelegramLinkByCustomer(ctx.adapter, query.customerId),
					),

					findByTelegramUser: createSenlyEndpoint(
						"/telegram/links/by-user",
						{
							method: "GET",
							query: z.object({
								telegramUserId: z.string().trim().min(1),
							}),
						},
						async ({ query }) =>
							findTelegramLinkByUser(ctx.adapter, query.telegramUserId),
					),

					unlink: createSenlyEndpoint(
						"/telegram/links/unlink",
						{
							method: "POST",
							body: z.object({
								customerId: z.string().trim().min(1),
							}),
						},
						async ({ body }) => {
							const unlinked = await deleteTelegramLinkByCustomer(
								ctx.adapter,
								body.customerId,
							);
							return { unlinked };
						},
					),
				},

				access: {
					issueInvite: createSenlyEndpoint(
						"/telegram/access/invite",
						{
							method: "POST",
							body: z.object({
								customerId: z.string().trim().min(1),
								chatId: z.string().trim().min(1),
								benefitGrantId: z.string().trim().min(1).optional(),
							}),
						},
						async ({ body }) => {
							const link = await findTelegramLinkByCustomer(
								ctx.adapter,
								body.customerId,
							);
							if (!link) {
								throw telegramErrors.linkNotFound();
							}

							const creds = getCredentials();
							const at = now();
							const expireDate =
								Math.floor(at.getTime() / 1000) +
								resolvedOptions.inviteExpireSeconds;
							const expiresAt = new Date(expireDate * 1000);

							const grants = await listChannelGrants(ctx.adapter, {
								customerId: body.customerId,
								chatId: body.chatId,
							});
							const existingGrant = grants.find(
								(g) =>
									(!body.benefitGrantId ||
										g.benefitGrantId === body.benefitGrantId) &&
									(g.status === "invited" || g.status === "pending_link"),
							);
							if (!existingGrant && (body.benefitGrantId || grants.length > 0))
								throw telegramErrors.grantInactive();

							if (existingGrant?.inviteUrl) {
								await revokeInviteBestEffort(
									creds.botToken,
									body.chatId,
									existingGrant.inviteUrl,
								);
							}

							let inviteUrl: string;
							try {
								const created = await botClient.createChatInviteLink({
									botToken: creds.botToken,
									chatId: body.chatId,
									memberLimit: 1,
									expireDate,
									name: `senly:${body.customerId.slice(0, 24)}`,
								});
								inviteUrl = created.inviteUrl;
							} catch (error) {
								if (error instanceof TelegramBotApiError) {
									throw telegramErrors.botApiError({ message: error.message });
								}
								throw error;
							}

							if (existingGrant) {
								const issued = await updateChannelGrant(
									ctx.adapter,
									existingGrant.id,
									{
										telegramUserId: link.telegramUserId,
										inviteUrl,
										status: "invited",
										failureReason: null,
										expiresAt,
									},
									at,
									existingGrant,
								);
								if (!issued) {
									await revokeInviteBestEffort(
										creds.botToken,
										body.chatId,
										inviteUrl,
									);
									throw telegramErrors.grantInactive();
								}
							}
							return {
								inviteUrl,
								expiresAt: expiresAt.toISOString(),
							};
						},
					),

					revokeMember: createSenlyEndpoint(
						"/telegram/access/revoke",
						{
							method: "POST",
							body: z.object({
								customerId: z.string().trim().min(1),
								chatId: z.string().trim().min(1),
							}),
						},
						async ({ body }) => {
							const creds = getCredentials();
							const link = await findTelegramLinkByCustomer(
								ctx.adapter,
								body.customerId,
							);
							const grants = await listChannelGrants(ctx.adapter, {
								customerId: body.customerId,
								chatId: body.chatId,
							});
							const activeGrants = grants.filter((g) => g.status !== "revoked");

							const targetUserId =
								link?.telegramUserId ??
								activeGrants.find((g) => g.telegramUserId)?.telegramUserId ??
								null;
							const numericUserId = parseNumericUserId(targetUserId);
							let kicked = false;

							if (numericUserId !== null) {
								try {
									await botClient.banChatMember({
										botToken: creds.botToken,
										chatId: body.chatId,
										userId: numericUserId,
									});
									await botClient.unbanChatMember({
										botToken: creds.botToken,
										chatId: body.chatId,
										userId: numericUserId,
										onlyIfBanned: true,
									});
									kicked = true;
								} catch (error) {
									if (error instanceof TelegramBotApiError) {
										throw telegramErrors.botApiError({
											message: error.message,
										});
									}
									throw error;
								}
							}

							for (const grant of activeGrants) {
								const removed = await claimRemoval(
									ctx,
									grant,
									async (current) => {
										if (current.inviteUrl && current.status !== "joined") {
											await botClient.revokeChatInviteLink({
												botToken: creds.botToken,
												chatId: body.chatId,
												inviteUrl: current.inviteUrl,
											});
										}
									},
								);
								if (!removed) continue;
								await ctx.events.emit(
									telegramEvents.memberRevoked.name,
									{
										grantId: grant.id,
										benefitGrantId: grant.benefitGrantId,
										customerId: grant.customerId,
										chatId: grant.chatId,
										telegramUserId: targetUserId,
										kicked,
									},
									{
										objectType: "telegram_channel_grant",
										objectId: grant.id,
										idempotencyKey: `tg:manual_revoke:${grant.id}`,
									},
								);
							}

							return { revoked: activeGrants.length > 0 || kicked };
						},
					),

					listGrants: createSenlyEndpoint(
						"/telegram/access/grants",
						{
							method: "GET",
							query: z.object({
								customerId: z.string().trim().min(1).optional(),
								chatId: z.string().trim().min(1).optional(),
								status: grantStatusSchema.optional(),
							}),
						},
						async ({ query }) => {
							const data = await listChannelGrants(ctx.adapter, {
								customerId: query.customerId,
								chatId: query.chatId,
								status: query.status,
							});
							return { data };
						},
					),
				},

				checkout: {
					promptPayment: createSenlyEndpoint(
						"/telegram/checkout/prompt",
						{
							method: "POST",
							body: z.object({
								telegramUserId: z.string().trim().min(1),
								items: z.array(checkoutItemSchema).min(1),
								phoneNumber: z.string().trim().min(1).optional(),
								currency: publishedCurrencySchema.optional(),
								idempotencyKey: z.string().trim().min(1).max(255),
							}),
						},
						async ({ body, context }) => {
							if (!resolvedOptions.checkout.enabled) {
								throw telegramErrors.checkoutDisabled();
							}

							const link = await findTelegramLinkByUser(
								ctx.adapter,
								body.telegramUserId,
							);
							const rawPhone = body.phoneNumber ?? link?.phoneNumber ?? null;
							const normalizedPhone = rawPhone
								? normalizeChatPhoneNumber(rawPhone)
								: null;
							if (!normalizedPhone) {
								throw telegramErrors.phoneRequired();
							}

							const result = await createAndPayInvoiceForPhone(context, ctx, {
								normalizedPhone,
								items: body.items,
								currency:
									body.currency ?? resolvedOptions.checkout.defaultCurrency,
								customerId: link?.customerId,
								metadata: {
									telegram_user_id: body.telegramUserId,
								},
								idempotencyKey: body.idempotencyKey,
							});

							await autoLinkTelegramCustomer(
								ctx.adapter,
								{
									customerId: result.customerId,
									telegramUserId: body.telegramUserId,
									phoneNumber: normalizedPhone,
								},
								now(),
							);

							await emitChatCheckoutPrompted(
								ctx,
								telegramEvents.checkoutPrompted.name,
								{
									customerId: result.customerId,
									invoiceId: result.invoiceId,
									paymentIntentId: result.paymentIntentId,
									telegramUserId: body.telegramUserId,
								},
								`tg:checkout:${body.idempotencyKey}`,
							);

							return result;
						},
					),

					sendPayLink: createSenlyEndpoint(
						"/telegram/checkout/pay-link",
						{
							method: "POST",
							body: z.object({
								telegramUserId: z.string().trim().min(1),
								items: z.array(checkoutItemSchema).min(1),
								currency: publishedCurrencySchema.optional(),
								messageText: z.string().trim().min(1).max(4096).optional(),
								buttonLabel: z.string().trim().min(1).max(64).optional(),
								idempotencyKey: z.string().trim().min(1).max(255),
							}),
						},
						async ({ body, context }) => {
							if (!resolvedOptions.checkout.enabled) {
								throw telegramErrors.checkoutDisabled();
							}

							const linkResult = await createCorePaymentLink(context, {
								items: body.items,
								currency:
									body.currency ?? resolvedOptions.checkout.defaultCurrency,
								baseUrl: resolvedOptions.miniAppOrigin ?? ctx.baseURL,
								metadata: {
									telegram_user_id: body.telegramUserId,
								},
								idempotencyKey: body.idempotencyKey,
							});

							const button: TelegramInlineKeyboardButton =
								resolvedOptions.miniAppOrigin
									? {
											text: body.buttonLabel ?? "Pay now",
											web_app: { url: linkResult.paymentLinkUrl },
										}
									: {
											text: body.buttonLabel ?? "Pay now",
											url: linkResult.paymentLinkUrl,
										};

							const creds = getCredentials();
							let messageId: number;
							try {
								const sent = await botClient.sendMessage({
									botToken: creds.botToken,
									chatId: body.telegramUserId,
									text: body.messageText ?? "Complete your payment below:",
									replyMarkup: {
										inline_keyboard: [[button]],
									},
								});
								messageId = sent.messageId;
							} catch (error) {
								if (error instanceof TelegramBotApiError) {
									throw telegramErrors.botApiError({ message: error.message });
								}
								throw error;
							}

							return {
								paymentLinkId: linkResult.paymentLinkId,
								paymentLinkUrl: linkResult.paymentLinkUrl,
								messageId,
							};
						},
					),
				},

				miniApp: {
					verifyInitData: createSenlyEndpoint(
						"/telegram/mini-app/verify",
						{
							method: "POST",
							body: z.object({
								initData: z.string().min(1),
								maxAgeSeconds: z.number().int().min(1).max(86_400).optional(),
							}),
						},
						async ({ body }) => {
							const creds = getCredentials();
							const verified = verifyTelegramInitData(
								body.initData,
								creds.botToken,
								now(),
								body.maxAgeSeconds,
							);
							if (!verified) {
								throw telegramErrors.initDataInvalid();
							}

							const link = await findTelegramLinkByUser(
								ctx.adapter,
								verified.telegramUserId,
							);
							return {
								telegramUserId: verified.telegramUserId,
								username: verified.username,
								customerId: link?.customerId ?? null,
							};
						},
					),
				},

				webhookReceive: createSenlyEndpoint(
					"/telegram/webhook",
					{
						method: "POST",
						disableBody: true,
						metadata: { scope: "http", public: true },
						use: [webhookRateLimit],
					},
					async (reqCtx) => {
						const creds = getCredentials();
						const request = reqCtx.request;
						if (!request) {
							throw telegramErrors.webhookUnauthorized();
						}
						const secretHeader = request.headers.get(
							"x-telegram-bot-api-secret-token",
						);
						if (
							!verifyTelegramWebhookSecret(secretHeader, creds.webhookSecret)
						) {
							throw telegramErrors.webhookUnauthorized();
						}

						let rawJson: unknown;
						try {
							rawJson = JSON.parse(await request.text());
						} catch {
							return { ok: true };
						}

						const parsed = telegramUpdateSchema.safeParse(rawJson);
						if (!parsed.success) {
							return { ok: true };
						}

						return runWithTransaction(
							ctx.adapter,
							async () => {
								const update = parsed.data;
								const at = now();
								const isNew = await recordInboundUpdateOnce(
									ctx.adapter,
									update.update_id,
									at,
								);
								if (!isNew) {
									return { ok: true };
								}

								let eventKind: "message" | "chat_member" | "other" = "other";
								let telegramUserId: string | null = null;
								let customerId: string | null = null;
								let chatId: string | null = null;
								let text: string | null = null;

								if (update.message) {
									eventKind = "message";
									const msg = update.message;
									const fromUser = msg.from;
									telegramUserId = fromUser ? String(fromUser.id) : null;
									chatId = msg.chat ? String(msg.chat.id) : null;
									text = msg.text ?? null;

									if (fromUser && msg.text) {
										const startToken = parseStartToken(msg.text);
										if (startToken) {
											const consumed = await consumeTelegramLinkToken(
												ctx.adapter,
												hashLinkToken(startToken),
												at,
											);
											if (consumed.status === "ok") {
												const linked = await upsertTelegramCustomerLink(
													ctx.adapter,
													{
														customerId: consumed.customerId,
														telegramUserId: String(fromUser.id),
														username: fromUser.username ?? null,
													},
													at,
												);
												customerId = linked.customerId;

												await ctx.events.emit(
													telegramEvents.accountLinked.name,
													{
														customerId: linked.customerId,
														telegramUserId: linked.telegramUserId,
														username: linked.username,
													},
													{
														objectType: "telegram_customer_link",
														objectId: linked.id,
														idempotencyKey: `tg:linked:${update.update_id}`,
													},
												);

												await enqueuePendingGrantsForCustomer(
													ctx,
													linked.customerId,
													linked.telegramUserId,
													at,
												);

												if (chatId) {
													await enqueueBotMessage(
														ctx,
														chatId,
														"Your account is now linked. Any active channel invites will arrive shortly.",
														`tg-msg-linked-${update.update_id}`,
													);
												}
											} else if (chatId) {
												const reply =
													consumed.status === "expired"
														? "This linking link has expired. Please request a fresh link."
														: "This linking link is invalid or has already been used.";
												await enqueueBotMessage(
													ctx,
													chatId,
													reply,
													`tg-msg-invalid-${update.update_id}`,
												);
											}
										}
									}

									if (
										fromUser &&
										msg.contact &&
										msg.contact.user_id !== undefined &&
										msg.contact.user_id === fromUser.id
									) {
										const normalized = normalizeChatPhoneNumber(
											msg.contact.phone_number,
										);
										if (normalized) {
											const existingLink = await updateTelegramLinkPhone(
												ctx.adapter,
												String(fromUser.id),
												normalized,
												fromUser.username ?? null,
												at,
											);
											if (existingLink) {
												customerId = existingLink.customerId;
											} else {
												const coreCustomer =
													await ctx.internalAdapter.findCustomerByPhone(
														normalized,
													);
												if (coreCustomer) {
													const linked = await autoLinkTelegramCustomer(
														ctx.adapter,
														{
															customerId: coreCustomer.id,
															telegramUserId: String(fromUser.id),
															username: fromUser.username ?? null,
															phoneNumber: normalized,
														},
														at,
													);
													if (linked) {
														customerId = linked.customerId;

														await ctx.events.emit(
															telegramEvents.accountLinked.name,
															{
																customerId: linked.customerId,
																telegramUserId: linked.telegramUserId,
																username: linked.username,
															},
															{
																objectType: "telegram_customer_link",
																objectId: linked.id,
																idempotencyKey: `tg:contact_linked:${update.update_id}`,
															},
														);

														await enqueuePendingGrantsForCustomer(
															ctx,
															linked.customerId,
															linked.telegramUserId,
															at,
														);
													}
												}
											}
										}
									}

									if (!customerId && telegramUserId) {
										const link = await findTelegramLinkByUser(
											ctx.adapter,
											telegramUserId,
										);
										customerId = link?.customerId ?? null;
									}
								} else if (update.chat_member) {
									eventKind = "chat_member";
									const cm = update.chat_member;
									chatId = String(cm.chat.id);
									telegramUserId = String(cm.new_chat_member.user.id);

									if (
										cm.invite_link?.invite_link &&
										JOINED_MEMBER_STATUSES.has(cm.new_chat_member.status)
									) {
										const grant = await findChannelGrantByInviteUrl(
											ctx.adapter,
											cm.invite_link.invite_link,
										);
										if (
											grant &&
											grant.status === "invited" &&
											(await updateChannelGrant(
												ctx.adapter,
												grant.id,
												{ status: "joined", telegramUserId },
												at,
												grant,
											))
										) {
											customerId = grant.customerId;

											await ctx.events.emit(
												telegramEvents.memberJoined.name,
												{
													grantId: grant.id,
													benefitGrantId: grant.benefitGrantId,
													customerId: grant.customerId,
													chatId: grant.chatId,
													telegramUserId,
												},
												{
													objectType: "telegram_channel_grant",
													objectId: grant.id,
													idempotencyKey: `tg:joined:${grant.id}`,
												},
											);
										}
									}

									if (!customerId) {
										const link = await findTelegramLinkByUser(
											ctx.adapter,
											telegramUserId,
										);
										customerId = link?.customerId ?? null;
									}
								}

								await ctx.events.emit(
									telegramEvents.updateReceived.name,
									{
										updateId: update.update_id,
										kind: eventKind,
										telegramUserId,
										customerId,
										chatId,
										text,
									},
									{
										objectType: "telegram_update",
										objectId: String(update.update_id),
										idempotencyKey: `tg:upd:${update.update_id}`,
									},
								);

								return { ok: true };
							},
							{ requireTransaction: true },
						);
					},
				),
			};
		},
	});
};
