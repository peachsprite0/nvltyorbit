import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";


export const workspaceLinks = sqliteTable("workspace_links", {
  guildId: text("guild_id").primaryKey(),
  workspaceId: integer("workspace_id").notNull(),
  apiUrl: text("api_url").notNull(),
  apiKey: text("api_key"),
  linkedBy: text("linked_by"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export type WorkspaceLink = typeof workspaceLinks.$inferSelect;
export type NewWorkspaceLink = typeof workspaceLinks.$inferInsert;

export const sessionAnnouncementSettings = sqliteTable("session_announcement_settings", {
  guildId: text("guild_id").primaryKey(),
  channelId: text("channel_id"),
  roleId: text("role_id"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  reminderMinutes: integer("reminder_minutes").notNull().default(15),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export type SessionAnnouncementSettings = typeof sessionAnnouncementSettings.$inferSelect;
export type NewSessionAnnouncementSettings = typeof sessionAnnouncementSettings.$inferInsert;

/**
 * Optional per-category channel overrides for session announcements. Categories
 * without a row fall back to session_announcement_settings.channel_id.
 */
export const sessionAnnouncementChannels = sqliteTable(
  "session_announcement_channels",
  {
    guildId: text("guild_id").notNull(),
    category: text("category").notNull(),
    channelId: text("channel_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [primaryKey({ columns: [table.guildId, table.category] })],
);

export type SessionAnnouncementChannel = typeof sessionAnnouncementChannels.$inferSelect;
export type NewSessionAnnouncementChannel = typeof sessionAnnouncementChannels.$inferInsert;

/**
 * One row per announced session, used to update the existing Discord message
 * instead of reposting it on every poll.
 */
export const sessionAnnouncements = sqliteTable(
  "session_announcements",
  {
    guildId: text("guild_id").notNull(),
    sessionId: text("session_id").notNull(),
    channelId: text("channel_id").notNull(),
    messageId: text("message_id").notNull(),
    status: text("status").notNull(),
    fingerprint: text("fingerprint").notNull(),
    remindedAt: integer("reminded_at", { mode: "timestamp_ms" }),
    announcedAt: integer("announced_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    primaryKey({ columns: [table.guildId, table.sessionId] }),
    index("session_announcements_guild_id_idx").on(table.guildId),
  ],
);

export type SessionAnnouncement = typeof sessionAnnouncements.$inferSelect;
export type NewSessionAnnouncement = typeof sessionAnnouncements.$inferInsert;
