import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type Guild,
  type GuildBasedChannel,
} from "discord.js";
import { Command } from "../base/classes/command.js";
import { baseEmbed } from "../functions/format.js";
import {
  disableAnnouncementSettings,
  getCategoryAnnouncementChannels,
  getEffectiveAnnouncementSettings,
  getStoredAnnouncementSettings,
  removeCategoryAnnouncementChannel,
  saveAnnouncementSettings,
  saveCategoryAnnouncementChannel,
  SESSION_CATEGORIES,
} from "../functions/sessionAnnouncements.js";

function categoryLabel(value: string): string {
  return SESSION_CATEGORIES.find((category) => category.value === value)?.name ?? value;
}

function findMissingChannelPermissions(
  guild: Guild | null,
  channel: GuildBasedChannel,
  roleId: string | null,
): string[] {
  const me = guild?.members.me;
  if (!me) return [];

  const permissions = channel.permissionsFor(me);
  const missing: string[] = [];

  if (!permissions?.has(PermissionFlagsBits.ViewChannel)) missing.push("View Channel");
  if (!permissions?.has(PermissionFlagsBits.SendMessages)) missing.push("Send Messages");
  if (!permissions?.has(PermissionFlagsBits.EmbedLinks)) missing.push("Embed Links");
  if (roleId && !permissions?.has(PermissionFlagsBits.MentionEveryone)) {
    missing.push("Mention @everyone, @here, and All Roles (needed for the reminder ping)");
  }

  return missing;
}

export default new Command({
  info: new SlashCommandBuilder()
    .setName("announcements")
    .setDescription("Configure automatic session announcements")
    .addSubcommand((subcommand) =>
      subcommand
        .setName("set")
        .setDescription("Route a session category to a channel")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("The announcements channel for this category")
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        )
        .addStringOption((option) =>
          option
            .setName("category")
            .setDescription("The session category to announce there")
            .setRequired(true)
            .addChoices(...SESSION_CATEGORIES),
        )
        .addRoleOption((option) =>
          option
            .setName("role")
            .setDescription("Optional role to ping when a session is about to start")
            .setRequired(false),
        )
        .addIntegerOption((option) =>
          option
            .setName("reminder")
            .setDescription("Minutes before the start time to send the reminder (default 15)")
            .setRequired(false)
            .setMinValue(1)
            .setMaxValue(120),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName("clear")
        .setDescription("Stop announcing a session category")
        .addStringOption((option) =>
          option
            .setName("category")
            .setDescription("The category to reset")
            .setRequired(true)
            .addChoices(...SESSION_CATEGORIES),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand.setName("disable").setDescription("Stop sending automatic session announcements"),
    )
    .addSubcommand((subcommand) =>
      subcommand.setName("status").setDescription("Show the current announcement configuration"),
    ),
  requiredPermissions: ["ManageGuild"],
  async execute(interaction) {
    if (!interaction.guildId) {
      await interaction.reply({
        content: "Use this command in a server.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const subcommand = interaction.options.getSubcommand();

    if (subcommand === "set") {
      const channel = interaction.options.getChannel("channel", true) as GuildBasedChannel;
      const category = interaction.options.getString("category", true);
      const role = interaction.options.getRole("role");
      const reminder = interaction.options.getInteger("reminder");

      if (!channel.isTextBased() || !channel.isSendable()) {
        await interaction.reply({
          content: "That channel cannot receive messages. Pick a normal text or announcement channel.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await saveCategoryAnnouncementChannel(interaction.guildId, category, channel.id);
      await saveAnnouncementSettings(interaction.guildId, {
        roleId: role?.id,
        reminderMinutes: reminder ?? undefined,
      });

      const settings = await getStoredAnnouncementSettings(interaction.guildId);
      const reminderMinutes = settings?.reminderMinutes ?? 15;
      const roleId = settings?.roleId ?? null;
      const label = categoryLabel(category);

      const embed = baseEmbed(
        `${label} session announcements`,
        `Sessions in the **${label}** category will be announced in <#${channel.id}>.`,
      ).addFields(
        { name: "Category", value: label, inline: true },
        { name: "Channel", value: `<#${channel.id}>`, inline: true },
        { name: "Reminder", value: `${reminderMinutes} minute(s) before start`, inline: true },
        { name: "Ping role", value: roleId ? `<@&${roleId}>` : "None", inline: true },
      );

      const missing = findMissingChannelPermissions(interaction.guild, channel, roleId);
      if (missing.length) {
        embed.addFields({
          name: "Missing permissions",
          value: missing.map((permission) => `• ${permission}`).join("\n"),
        });
      }

      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      return;
    }

    if (subcommand === "clear") {
      const category = interaction.options.getString("category", true);
      const removed = await removeCategoryAnnouncementChannel(interaction.guildId, category);
      const label = categoryLabel(category);
      const settings =
        (await getStoredAnnouncementSettings(interaction.guildId)) ??
        (await getEffectiveAnnouncementSettings(interaction.guildId));
      const fallback = settings?.channelId;

      let content: string;
      if (!removed) {
        content = `No channel is configured for **${label}** sessions.`;
      } else if (fallback) {
        content = `**${label}** sessions will use the fallback channel <#${fallback}> again.`;
      } else {
        content = `**${label}** sessions will no longer be announced.`;
      }

      await interaction.reply({ content, flags: MessageFlags.Ephemeral });
      return;
    }

    if (subcommand === "disable") {
      const disabled = await disableAnnouncementSettings(interaction.guildId);

      await interaction.reply({
        content: disabled
          ? "Automatic session announcements have been disabled."
          : "Automatic session announcements were not configured on this server.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const settings =
      (await getStoredAnnouncementSettings(interaction.guildId)) ??
      (await getEffectiveAnnouncementSettings(interaction.guildId));
    const embed = baseEmbed("Session announcement settings");

    if (!settings) {
      embed.setDescription(
        "Not configured. Use `/announcements set channel:#channel category:<type>` to start announcing sessions.",
      );
    } else {
      const categoryChannels = await getCategoryAnnouncementChannels(interaction.guildId);
      const categoryLines = SESSION_CATEGORIES.map(({ name, value }) => {
        const channelId = categoryChannels.get(value);
        return `**${name}:** ${channelId ? `<#${channelId}>` : "Not configured"}`;
      }).join("\n");

      embed
        .setDescription(settings.enabled ? "Automatic session announcements are **enabled**." : "Automatic session announcements are **disabled**.")
        .addFields(
          { name: "Reminder", value: `${settings.reminderMinutes} minute(s) before start`, inline: true },
          {
            name: "Ping role",
            value: settings.roleId ? `<@&${settings.roleId}>` : "None",
            inline: true,
          },
        );

      if (settings.channelId) {
        embed.addFields({
          name: "Fallback channel",
          value: `<#${settings.channelId}>`,
          inline: true,
        });
      }

      embed.addFields({ name: "Category channels", value: categoryLines });
    }

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
});
