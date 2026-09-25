import { Monitor, Moon, Sun } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@extensionstart/ui";
import { CardDescription } from "@extensionstart/ui"; // module:paywall
import { useTheme } from "@/hooks/useTheme";
import { type ThemeSetting } from "@/utils/settings";
import { sendMessage } from "@/utils/messaging"; // module:paywall

const THEME_OPTIONS: Array<{ value: ThemeSetting; label: string; icon: typeof Sun }> = [
  { value: "auto", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/**
 * In-UI settings (no native options page) — rendered as the Settings tab of
 * the popup and sidepanel. Everything reads/writes the shared settings
 * store, so surfaces stay in sync.
 */
export default function SettingsView() {
  const { theme, setTheme } = useTheme();

  return (
    <div className="flex flex-col gap-3 p-4">
      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
        </CardHeader>
        <CardContent className="flex gap-2" role="radiogroup" aria-label="Theme">
          {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
            <Button
              key={value}
              variant={theme === value ? "default" : "outline"}
              size="sm"
              role="radio"
              aria-checked={theme === value}
              className="flex-1 gap-1.5"
              onClick={() => setTheme(value)}
            >
              <Icon className="size-3.5" aria-hidden="true" />
              {label}
            </Button>
          ))}
        </CardContent>
      </Card>

      {/* module:paywall:start */}
      {import.meta.env.DEV && (
        <Card>
          <CardHeader>
            <CardTitle>Paywall dev tools</CardTitle>
            <CardDescription>
              Dev builds only — open the upgrade prompt and reset local paywall state (see
              extensionstart.com/docs/guides/paywall).
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void sendMessage("paywallOpen")}>
              Open paywall
            </Button>
            <Button variant="danger" size="sm" onClick={() => void sendMessage("paywallReset")}>
              Reset paywall state
            </Button>
          </CardContent>
        </Card>
      )}
      {/* module:paywall:end */}
    </div>
  );
}
