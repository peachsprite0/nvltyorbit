import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AttachmentBuilder } from "discord.js";

export interface Banner {
  path: string;
  name: string;
}

const BANNER_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "bg.png");

export const SESSION_BANNER: Banner = {
  path: BANNER_PATH,
  name: "bg.png",
};

export function createBannerAttachment(banner: Banner = SESSION_BANNER): AttachmentBuilder {
  return new AttachmentBuilder(banner.path).setName(banner.name);
}

export function readBanner(banner: Banner = SESSION_BANNER): Buffer {
  return readFileSync(banner.path);
}