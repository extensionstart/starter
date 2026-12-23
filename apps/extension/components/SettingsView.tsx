import { Monitor, Moon, Sun } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@extensionstart/ui";
import { CardDescription } from "@extensionstart/ui"; // module:billing
import { useTheme } from "@/hooks/useTheme";
import { type ThemeSetting } from "@/utils/settings";
import { sendMessage } from "@/utils/messaging"; // module:billing

const THEME_OPTIONS: Array<{ value: ThemeSetting; label: string; icon: typeof Sun }> = [
  { value: "auto", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/**
 * The hub's Settings tab (components/HubPage.tsx); there is no separate
 * options page. Everything here reads and writes the shared settings store, so the
 * surfaces stay in sync.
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

      {/* module:billing:start */}
      {import.meta.env.DEV && (
        <Card>
          <CardHeader>
            <CardTitle>Paywall dev tools</CardTitle>
            <CardDescription>
              Dev builds only: open the upgrade prompt and reset local paywall state (see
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
      {/* module:billing:end */}

      <p className="text-center text-xs text-muted-foreground">Version {browser.runtime.getManifest().version}</p>
    </div>
  );
}
