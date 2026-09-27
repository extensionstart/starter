import { defineStore } from "@extensionstart/core-ext";

/**
 * User settings: one storage-backed store every surface shares. The Settings
 * tab writes it; every other surface follows through storage.onChanged.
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
