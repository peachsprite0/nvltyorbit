
import path from "path";
import fs from "fs";
import chalk from "chalk";
import "dotenv/config";
import "./base/types/env";
import "./db/index.js";
import type { Command } from "./base/classes/command";
import { Client, Collection, GatewayIntentBits } from "discord.js";
import { pathToFileURL } from "url";
import { logger } from "./functions/logger";
import { loadCommands } from "./functions/loadCommands";

export const client = new Client({
    intents: [
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.Guilds
    ]
}) as Client & { commands: Collection<string, Command> };

client.commands = new Collection();

// Better Stack heartbeat monitoring
async function sendHeartbeat(): Promise<void> {
    const url = process.env.BETTER_STACK_HEARTBEAT_URL;

    if (!url || !client.isReady()) return;

    try {
        const response = await fetch(url, {
            method: "GET",
            signal: AbortSignal.timeout(10000)
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
    } catch (error) {
        logger.warn(
            `Better Stack heartbeat failed: ${
                error instanceof Error ? error.message : "Unknown error"
            }`
        );
    }
}

// Start monitoring once Discord is connected
client.once("clientReady", () => {
    if (process.env.BETTER_STACK_HEARTBEAT_URL) {
        void sendHeartbeat();
        setInterval(sendHeartbeat, 60000);
        logger.deploy("Better Stack heartbeat monitoring started.");
    } else {
        logger.warn("Better Stack heartbeat monitoring is not configured.");
    }
});

const commandsPath = path.join(__dirname, "commands");
const commandFiles = fs
    .readdirSync(commandsPath)
    .filter((file) => file.endsWith(".js") || file.endsWith(".ts"));

const eventsPath = path.join(__dirname, "events");
const eventFiles = fs
    .readdirSync(eventsPath)
    .filter((file) => file.endsWith(".js") || file.endsWith(".ts"));

(async () => {
    for (const file of commandFiles) {
        const filePath = path.join(commandsPath, file);
        const command = (await import(pathToFileURL(filePath).href)).default;

        if (command != undefined && Object.keys(command).length !== 0) {
            client.commands!.set(command.data.name, command);
            logger.deploy(`Loaded command ${chalk.bold(file.replace(/\.[jt]s$/, ''))}`);
        } else {
            logger.warn(`Couldn't load command ${chalk.bold(file.replace(/\.[jt]s$/, ''))}`);
        }
    }

    for (const file of eventFiles) {
        const filePath = path.join(eventsPath, file);
        const { once, name, execute } = (
            await import(pathToFileURL(filePath).href)
        ).default;

        if (once) {
            client.once(name, (...args) => execute(client, ...args));
        } else {
            client.on(name, (...args) => execute(client, ...args));
        }

        logger.deploy(`Loaded event ${file.replace(/\.[jt]s$/, '')}`);
    }

    await loadCommands();
    await client.login(process.env.TOKEN);
})();
