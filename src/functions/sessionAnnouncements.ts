import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Colors,
  ContainerBuilder,
  MessageFlags,
  SeparatorSpacingSize,
  type AttachmentBuilder,
  type Client,
  type Guild,
  type Message,
  type TextChannel,
} from "discord.js";
import { db } from "../db/index.js";
import {
  sessionAnnouncements,
  sessionAnnouncementChannels,
  sessionAnnouncementSettings,
  type SessionAnnouncementSettings,
} from "../db/schema.js";
import { Colors as BotColors } from "../base/colors.js";
import { createBannerAttachment, SESSION_BANNER } from "./banner.js";
import { discordTimestamp, number, text, toDate, truncate } from "./format.js";
import { logger } from "./logger.js";
import { getOrbitConfig, orbitRequest, type OrbitConfig } from "./orbit.js";

const DEFAULT_DURATION_MS = 60 * 60 * 1000;
const DEFAULT_REMINDER_MINUTES = 15;
const MAX_PAGES = 10;
const PAGE_SIZE = 100;

export const SESSION_CATEGORIES = [
  { name: "Shift", value: "shift" },
  { name: "Training", value: "training" },
  { name: "Event", value: "event" },
  { name: "Other", value: "other" },
] as const;

export type SessionCategory = (typeof SESSION_CATEGORIES)[number]["value"];

export function normalizeSessionCategory(
  value: string | null | undefined,
): string {
  return (value ?? "").trim().toLowerCase();
}

export function resolveSessionCategory(session: OrbitSession): string {
  const category = normalizeSessionCategory(session.type?.category);
  return SESSION_CATEGORIES.some((entry) => entry.value === category)
    ? category
    : "other";
}

export type SessionState =
  | "scheduled"
  | "joinable"
  | "in-progress"
  | "ended"
  | "cancelled";

export interface OrbitSessionSlot {
  id?: string;
  name?: string | null;
  slots?: number | null;
}

export interface OrbitSessionType {
  id?: string;
  name?: string | null;
  description?: string | null;
  category?: string | null;
  gameId?: number | string | null;
  slots?: number | OrbitSessionSlot[] | null;
}

export interface OrbitSessionHost {
  userId?: number | string | null;
  username?: string | null;
  thumbnail?: string | null;
}

export interface OrbitSessionParticipant {
  userId?: number | string | null;
  username?: string | null;
  slot?: number | null;
  role?: string | null;
  thumbnail?: string | null;
}

export interface OrbitSession {
  id?: string;
  name?: string | null;
  date?: string | null;
  startedAt?: string | null;
  ended?: string | boolean | null;
  endedAt?: string | null;
  cancelled?: boolean;
  cancellationReason?: string | null;
  status?: string | null;
  type?: OrbitSessionType | null;
  host?: OrbitSessionHost | null;
  participants?: OrbitSessionParticipant[];
}

interface SessionsResponse {
  success?: boolean;
  sessions?: OrbitSession[];
  pagination?: {
    total?: number;
    page?: number;
    pageSize?: number;
    totalPages?: number;
  };
}

interface SessionTiming {
  state: SessionState;
  start: Date | null;
  end: Date | null;
}

function resolveSessionTiming(
  session: OrbitSession,
  reminderMinutes: number,
): SessionTiming {
  const start = toDate(session.date) ?? toDate(session.startedAt);
  const explicitEnd =
    toDate(session.endedAt) ??
    (typeof session.ended === "string" ? toDate(session.ended) : null);
  const end =
    explicitEnd ??
    (start ? new Date(start.getTime() + DEFAULT_DURATION_MS) : null);
  const now = Date.now();
  const rawStatus = (session.status ?? "").toLowerCase();

  if (session.cancelled || rawStatus === "cancelled") {
    return { state: "cancelled", start, end };
  }

  if (
    rawStatus === "ended" ||
    session.ended === true ||
    (end && now >= end.getTime())
  ) {
    return { state: "ended", start, end };
  }

  if (
    rawStatus === "in_progress" ||
    rawStatus === "in-progress" ||
    session.startedAt
  ) {
    return { state: "in-progress", start, end };
  }

  if (start) {
    const startMs = start.getTime();
    if (now >= startMs) return { state: "in-progress", start, end };
    if (now >= startMs - reminderMinutes * 60_000)
      return { state: "joinable", start, end };
  }

  return { state: "scheduled", start, end };
}

function totalSlots(type: OrbitSessionType | null | undefined): number | null {
  const slots = type?.slots;
  if (typeof slots === "number" && Number.isFinite(slots)) return slots;
  if (!Array.isArray(slots)) return null;

  return slots.reduce((total, slot) => total + number(slot.slots), 0);
}

function robloxUserUrl(
  userId: number | string | null | undefined,
): string | null {
  if (userId === null || userId === undefined || userId === "") return null;
  return `https://www.roblox.com/users/${userId}/profile`;
}

function formatHost(host: OrbitSessionHost | null | undefined): string {
  const username = text(host?.username, "");
  if (!username) return "Not assigned";

  const url = robloxUserUrl(host?.userId);
  return url ? `[@${username}](${url})` : `@${username}`;
}

function isSessionClaimed(session: OrbitSession): boolean {
  const host = session.host;
  if (!host) return false;

  const hasUsername = text(host.username, "") !== "";
  const hasUserId =
    host.userId !== null && host.userId !== undefined && host.userId !== "";

  return hasUsername || hasUserId;
}

function gameUrl(type: OrbitSessionType | null | undefined): string | null {
  if (
    type?.gameId === null ||
    type?.gameId === undefined ||
    type?.gameId === ""
  )
    return null;
  return `https://www.roblox.com/games/${type.gameId}`;
}

function statusLine(state: SessionState): string {
  switch (state) {
    case "cancelled":
      return "This session has been **cancelled**.";
    case "ended":
      return "This session has **ended**. Thanks to everyone who came out!";
    case "in-progress":
      return "This session is **happening right now**. Hop in!";
    case "joinable":
      return "This session is about to start — you can join now to get settled in.";
    default:
      return "A session has been scheduled.";
  }
}

const CATEGORY_EMOJI: Record<string, string> = {
  shift: "🛒",
  training: "🎓",
  event: "🎉",
  other: "📌",
};

const STATE_LABEL: Record<SessionState, string> = {
  scheduled: "🗓️ Scheduled",
  joinable: "🟡 Joinable",
  "in-progress": "🟢 In progress",
  ended: "⚫ Ended",
  cancelled: "🔴 Cancelled",
};

const STATE_COLOR: Record<SessionState, number> = {
  scheduled: BotColors.main,
  joinable: Colors.Yellow,
  "in-progress": Colors.Green,
  ended: Colors.DarkGrey,
  cancelled: Colors.Red,
};

interface SessionMessagePayload {
  components: (ContainerBuilder | ActionRowBuilder<ButtonBuilder>)[];
  files: AttachmentBuilder[];
  flags: MessageFlags.IsComponentsV2;
}

function buildSessionMessage(
  session: OrbitSession,
  timing: SessionTiming,
): SessionMessagePayload {
  const typeName = text(session.type?.name, "Session");
  const category = resolveSessionCategory(session);
  const categoryLabel = `${category.charAt(0).toUpperCase()}${category.slice(1)}`;
  const emoji = CATEGORY_EMOJI[category] ?? "📌";
  const start = timing.start;
  const game = gameUrl(session.type);
  const finished = timing.state === "ended" || timing.state === "cancelled";

  const suffix =
    timing.state === "ended"
      ? " — Finished"
      : timing.state === "cancelled"
        ? " — Cancelled"
        : "";

  const header =
    `## ${emoji} ${truncate(session.name || typeName, 200)}${suffix}\n` +
    `-# ${categoryLabel}`;

  const statusBlock = [
    statusLine(timing.state),
    session.cancellationReason
      ? `> **Reason:** ${truncate(session.cancellationReason, 500)}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  const details = [
    `**Host**: ${formatHost(session.host)}`,
    `**Status**: ${STATE_LABEL[timing.state]}`,
    `**Start Time**: ${
      start
        ? `${discordTimestamp(start, "F")} (${discordTimestamp(start, "R")})`
        : "Not scheduled"
    }`,
  ].join("\n");

  const container = new ContainerBuilder()
    .setAccentColor(STATE_COLOR[timing.state])
    .addTextDisplayComponents((t) => t.setContent(header))
    .addSeparatorComponents((s) => s.setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents((t) =>
      t.setContent(`${statusBlock}\n\n${details}`),
    );

  container
    .addMediaGalleryComponents((m) =>
      m.addItems((item) => item.setURL(`attachment://${SESSION_BANNER.name}`)),
    )
    .addTextDisplayComponents((t) =>
      t.setContent(`-# Session ID: ${text(session.id, "unknown")}`),
    );

  const components: SessionMessagePayload["components"] = [container];

  if (game && !finished) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setLabel("Join on Roblox")
          .setStyle(ButtonStyle.Link)
          .setURL(game),
      ),
    );
  }

  return {
    components,
    files: [createBannerAttachment()],
    flags: MessageFlags.IsComponentsV2,
  };
}

function buildFingerprint(
  session: OrbitSession,
  timing: SessionTiming,
): string {
  const participants = (session.participants ?? [])
    .map((participant) =>
      [
        participant.userId,
        participant.username,
        participant.slot,
        participant.role,
      ].join(":"),
    )
    .sort()
    .join("|");

  return createHash("sha256")
    .update(
      JSON.stringify({
        name: session.name,
        date: session.date,
        startedAt: session.startedAt,
        ended: session.ended,
        endedAt: session.endedAt,
        cancelled: session.cancelled,
        cancellationReason: session.cancellationReason,
        state: timing.state,
        type: session.type,
        host: session.host,
        participants,
      }),
    )
    .digest("hex");
}

function isReminderDue(timing: SessionTiming): boolean {
  return timing.state === "joinable" || timing.state === "in-progress";
}

async function fetchTextChannel(
  guild: Guild,
  channelId: string,
): Promise<TextChannel | null> {
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return null;
  return channel as TextChannel;
}

async function fetchUpcomingSessions(
  config: OrbitConfig,
): Promise<OrbitSession[]> {
  const sessions: OrbitSession[] = [];
  let page = 1;

  while (page <= MAX_PAGES) {
    const response = await orbitRequest<SessionsResponse>(
      config,
      "/sessions/upcoming",
      {
        query: { page, limit: PAGE_SIZE },
      },
    );

    const batch = response.sessions ?? [];
    sessions.push(...batch);

    const totalPages = response.pagination?.totalPages;
    if (batch.length === 0) break;
    if (typeof totalPages === "number" && page >= totalPages) break;
    if (typeof totalPages !== "number" && batch.length < PAGE_SIZE) break;

    page += 1;
  }

  return sessions;
}

export async function getStoredAnnouncementSettings(
  guildId: string,
): Promise<SessionAnnouncementSettings | null> {
  const row = await db
    .select()
    .from(sessionAnnouncementSettings)
    .where(eq(sessionAnnouncementSettings.guildId, guildId))
    .get();

  return row ?? null;
}

export async function getEffectiveAnnouncementSettings(
  guildId: string,
): Promise<SessionAnnouncementSettings | null> {
  const stored = await getStoredAnnouncementSettings(guildId);
  if (stored) return stored.enabled ? stored : null;

  const channelId = process.env.SESSION_ANNOUNCEMENTS_CHANNEL_ID?.trim();
  const configuredGuild = process.env.GUILD_ID?.trim();

  if (!channelId) return null;
  if (configuredGuild && configuredGuild !== guildId) return null;

  const now = new Date();
  return {
    guildId,
    channelId,
    roleId: process.env.SESSION_ANNOUNCEMENTS_ROLE_ID?.trim() || null,
    enabled: true,
    reminderMinutes: DEFAULT_REMINDER_MINUTES,
    createdAt: now,
    updatedAt: now,
  };
}

export async function saveAnnouncementSettings(
  guildId: string,
  settings: { roleId?: string | null; reminderMinutes?: number },
): Promise<void> {
  const now = new Date();
  const existing = await getStoredAnnouncementSettings(guildId);

  if (existing) {
    const updates: {
      enabled: boolean;
      updatedAt: Date;
      roleId?: string | null;
      reminderMinutes?: number;
    } = { enabled: true, updatedAt: now };

    if (settings.roleId !== undefined) updates.roleId = settings.roleId;
    if (settings.reminderMinutes !== undefined)
      updates.reminderMinutes = settings.reminderMinutes;

    await db
      .update(sessionAnnouncementSettings)
      .set(updates)
      .where(eq(sessionAnnouncementSettings.guildId, guildId));

    return;
  }

  const fallback = await getEffectiveAnnouncementSettings(guildId);

  await db.insert(sessionAnnouncementSettings).values({
    guildId,
    channelId: fallback?.channelId ?? null,
    roleId: settings.roleId ?? fallback?.roleId ?? null,
    enabled: true,
    reminderMinutes:
      settings.reminderMinutes ??
      fallback?.reminderMinutes ??
      DEFAULT_REMINDER_MINUTES,
    createdAt: now,
    updatedAt: now,
  });
}

export async function getCategoryAnnouncementChannels(
  guildId: string,
): Promise<Map<string, string>> {
  const rows = await db
    .select()
    .from(sessionAnnouncementChannels)
    .where(eq(sessionAnnouncementChannels.guildId, guildId));

  return new Map(rows.map((row) => [row.category, row.channelId]));
}

export async function saveCategoryAnnouncementChannel(
  guildId: string,
  category: string,
  channelId: string,
): Promise<void> {
  const now = new Date();

  await db
    .insert(sessionAnnouncementChannels)
    .values({
      guildId,
      category: normalizeSessionCategory(category),
      channelId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        sessionAnnouncementChannels.guildId,
        sessionAnnouncementChannels.category,
      ],
      set: {
        channelId,
        updatedAt: now,
      },
    });
}

export async function removeCategoryAnnouncementChannel(
  guildId: string,
  category: string,
): Promise<boolean> {
  const removed = await db
    .delete(sessionAnnouncementChannels)
    .where(
      and(
        eq(sessionAnnouncementChannels.guildId, guildId),
        eq(
          sessionAnnouncementChannels.category,
          normalizeSessionCategory(category),
        ),
      ),
    )
    .returning({ category: sessionAnnouncementChannels.category });

  return removed.length > 0;
}

export async function disableAnnouncementSettings(
  guildId: string,
): Promise<boolean> {
  const existing = await getStoredAnnouncementSettings(guildId);

  if (existing) {
    await db
      .update(sessionAnnouncementSettings)
      .set({ enabled: false, updatedAt: new Date() })
      .where(eq(sessionAnnouncementSettings.guildId, guildId));

    return true;
  }

  const effective = await getEffectiveAnnouncementSettings(guildId);
  if (!effective) return false;

  const now = new Date();
  await db.insert(sessionAnnouncementSettings).values({
    guildId,
    channelId: effective.channelId,
    roleId: effective.roleId,
    enabled: false,
    reminderMinutes: effective.reminderMinutes,
    createdAt: now,
    updatedAt: now,
  });

  return true;
}

async function deleteAnnouncementMessage(
  guild: Guild,
  channelId: string,
  messageId: string,
): Promise<void> {
  const channel = await fetchTextChannel(guild, channelId);
  if (!channel) return;

  const message = await channel.messages.fetch(messageId).catch(() => null);
  if (message) {
    await message.delete().catch((error) => {
      logger.debug(
        `[announcements] Could not delete message ${messageId}: ${String(error)}`,
      );
    });
  }
}

async function syncSessionAnnouncement(
  guild: Guild,
  settings: SessionAnnouncementSettings,
  session: OrbitSession,
  targetChannelId: string,
): Promise<void> {
  const sessionId = text(session.id, "");
  if (!sessionId) return;

  const timing = resolveSessionTiming(session, settings.reminderMinutes);
  const existing = await db
    .select()
    .from(sessionAnnouncements)
    .where(
      and(
        eq(sessionAnnouncements.guildId, guild.id),
        eq(sessionAnnouncements.sessionId, sessionId),
      ),
    )
    .get();

  if (!existing && (timing.state === "ended" || timing.state === "cancelled")) {
    return;
  }

  const fingerprint = buildFingerprint(session, timing);
  const reminderDue = isReminderDue(timing);
  const needsReminder = reminderDue && !existing?.remindedAt;
  const payload = buildSessionMessage(session, timing);

  const channel = await fetchTextChannel(guild, targetChannelId);
  if (!channel) {
    logger.warn(
      `[announcements] Channel ${targetChannelId} for guild ${guild.id} is missing or not text-based`,
    );
    return;
  }

  const pingIfNeeded = async (target: Message): Promise<void> => {
    if (!needsReminder || !settings.roleId) return;

    const label = truncate(session.name || "A session", 100);
    const when = timing.state === "in-progress" ? "is live now" : "is starting soon";

    await channel
      .send({
        content: `<@&${settings.roleId}> **${label}** ${when}! ${target.url}`,
        allowedMentions: { roles: [settings.roleId] },
      })
      .catch((error) => {
        logger.warn(`[announcements] Could not send reminder ping: ${String(error)}`);
      });
  };

  if (!existing) {
    const sent = await channel.send(payload);
    await pingIfNeeded(sent);
    await db.insert(sessionAnnouncements).values({
      guildId: guild.id,
      sessionId,
      channelId: targetChannelId,
      messageId: sent.id,
      status: timing.state,
      fingerprint,
      remindedAt: needsReminder ? new Date() : null,
    });
    logger.info(
      `[announcements] Posted session ${sessionId} in ${guild.name} (#${channel.name})`,
    );
    return;
  }

  const updateRow = async (
    messageId: string,
    channelId = existing.channelId,
  ): Promise<void> => {
    await db
      .update(sessionAnnouncements)
      .set({
        channelId,
        messageId,
        status: timing.state,
        fingerprint,
        remindedAt: needsReminder ? new Date() : existing.remindedAt,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(sessionAnnouncements.guildId, guild.id),
          eq(sessionAnnouncements.sessionId, sessionId),
        ),
      );
  };

  if (existing.channelId !== targetChannelId) {
    const sent = await channel.send(payload);
    await pingIfNeeded(sent);
    await deleteAnnouncementMessage(
      guild,
      existing.channelId,
      existing.messageId,
    );
    await updateRow(sent.id, targetChannelId);
    logger.info(
      `[announcements] Moved session ${sessionId} to channel ${targetChannelId}`,
    );
    return;
  }

  const message = await channel.messages
    .fetch(existing.messageId)
    .catch(() => null);
  if (!message) {
    const sent = await channel.send(payload);
    await pingIfNeeded(sent);
    await updateRow(sent.id);
    logger.info(
      `[announcements] Reposted missing announcement for session ${sessionId}`,
    );
    return;
  }

  if (
    existing.fingerprint === fingerprint &&
    !needsReminder &&
    existing.status === timing.state
  ) {
    return;
  }

  await message.edit(payload);
  await pingIfNeeded(message);
  await updateRow(message.id);

  if (needsReminder) {
    logger.info(`[announcements] Sent start reminder for session ${sessionId}`);
  } else {
    logger.debug(
      `[announcements] Updated announcement for session ${sessionId}`,
    );
  }
}

async function removeMissingAnnouncements(
  guild: Guild,
  seenSessionIds: Set<string>,
): Promise<void> {
  const rows = await db
    .select()
    .from(sessionAnnouncements)
    .where(eq(sessionAnnouncements.guildId, guild.id));

  for (const row of rows) {
    if (seenSessionIds.has(row.sessionId)) continue;

    await deleteAnnouncementMessage(guild, row.channelId, row.messageId);
    await db
      .delete(sessionAnnouncements)
      .where(
        and(
          eq(sessionAnnouncements.guildId, guild.id),
          eq(sessionAnnouncements.sessionId, row.sessionId),
        ),
      );
    logger.debug(
      `[announcements] Removed announcement for finished session ${row.sessionId}`,
    );
  }
}

export async function runAnnouncementTick(client: Client): Promise<void> {
  for (const guild of client.guilds.cache.values()) {
    const settings = await getEffectiveAnnouncementSettings(guild.id);
    if (!settings) continue;

    const config = await getOrbitConfig(guild.id);
    if (!config) {
      logger.debug(
        `[announcements] Guild ${guild.id} has no Orbit workspace linked`,
      );
      continue;
    }

    let sessions: OrbitSession[];
    try {
      sessions = await fetchUpcomingSessions(config);
    } catch (error) {
      logger.error(
        `[announcements] Could not fetch sessions for guild ${guild.id}`,
        error,
      );
      continue;
    }

    const seenSessionIds = new Set<string>();
    const categoryChannels = await getCategoryAnnouncementChannels(guild.id);

    for (const session of sessions) {
      const sessionId = text(session.id, "");
      if (!sessionId) continue;

      if (!isSessionClaimed(session)) {
        logger.debug(`[announcements] Skipping unclaimed session ${sessionId}`);
        continue;
      }
      seenSessionIds.add(sessionId);

      const category = resolveSessionCategory(session);
      const channelId = categoryChannels.get(category) ?? settings.channelId;

      if (!channelId) {
        logger.debug(
          `[announcements] No channel configured for ${category} sessions in guild ${guild.id}`,
        );
        continue;
      }

      try {
        await syncSessionAnnouncement(guild, settings, session, channelId);
      } catch (error) {
        logger.error(
          `[announcements] Failed to sync session ${sessionId}`,
          error,
        );
      }
    }

    try {
      await removeMissingAnnouncements(guild, seenSessionIds);
    } catch (error) {
      logger.error(
        `[announcements] Failed to reconcile sessions for guild ${guild.id}`,
        error,
      );
    }
  }
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let tickRunning = false;

export function startSessionAnnouncementScheduler(client: Client): void {
  if (schedulerTimer) return;

  const configuredInterval = Number(
    process.env.SESSION_ANNOUNCEMENTS_INTERVAL_MINUTES,
  );
  const intervalMinutes =
    Number.isFinite(configuredInterval) && configuredInterval > 0
      ? configuredInterval
      : 3;

  const tick = async (): Promise<void> => {
    if (tickRunning) return;
    tickRunning = true;

    try {
      await runAnnouncementTick(client);
    } catch (error) {
      logger.error("[announcements] Announcement tick failed", error);
    } finally {
      tickRunning = false;
    }
  };

  void tick();
  schedulerTimer = setInterval(() => void tick(), intervalMinutes * 60_000);
  (schedulerTimer as { unref?: () => void }).unref?.();

  logger.info(
    `[announcements] Session announcement scheduler started (every ${intervalMinutes} min)`,
  );
}
