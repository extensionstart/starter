import { defineStore } from "@extensionstart/core-ext";

/**
 * User settings — one storage-backed store shared by every surface (the
 * Settings tab writes; the popup, side panel and on-page UI react through
 * storage.onChanged).
 */
export type ThemeSetting = "auto" | "light" | "dark";

export interface Settings {
  theme: ThemeSetting;
}

export const settings = defineStore<Settings>({
  key: "settings",
  area: "local",
  defaults: {
    theme: "auto",
  },
});
