import { Home as HomeIcon, Settings as SettingsIcon, User as UserIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { TrialBanner, UsageMeter } from "@extensionstart/paywall/react"; // module:paywall
import { cn, Skeleton } from "@extensionstart/ui";
import AccountMenu from "@/components/account/AccountMenu";
import ConnectBackend from "@/components/account/ConnectBackend";
import PlanRow, { useUpgrade } from "@/components/account/PlanRow"; // module:billing
import SignInView from "@/components/account/SignInView";
import UserProfile from "@/components/account/UserProfile";
import SettingsView from "@/components/SettingsView";
import useAuth from "@/hooks/useAuth";
import { siteConfig } from "@/site.config";
import { sendMessage } from "@/utils/messaging";

const PREMIUM_ENABLED = import.meta.env.WXT_PREMIUM === "true"; // module:paywall

type TabId = "home" | "account" | "settings";

const TABS: Array<{ id: TabId; label: string; icon: typeof UserIcon }> = [
  { id: "home", label: siteConfig.tabs.home, icon: HomeIcon },
  { id: "account", label: "Account", icon: UserIcon },
  { id: "settings", label: "Settings", icon: SettingsIcon },
];

const signOut = () => {
  sendMessage("signOut").catch((error) => console.error("Sign-out failed:", error));
};

/**
 * The popup and side panel surface: Home | Account | Settings tabs, one
 * component for both pages. Home is `children`, the product
 * (components/YourFeature.tsx), and opens first for guests and signed-in
 * users alike, so a free feature is never behind sign-in. Account is a list:
 * identity, the plan with one action (components/account/PlanRow.tsx), then
 * the menu. Settings live here too; there is no separate options page.
 */
export default function AccountHub({ children }: { children?: ReactNode }) {
  const { user, loading: authLoading, backendConfigured } = useAuth();
  const [tab, setTab] = useState<TabId>("home");

  // Anonymous guests see the sign-in surface: upgrading links the account
  // in place (same uid), so nothing is lost by signing in.
  const signedIn = user !== null && !user.isAnonymous;
  const { upgrade, picker } = useUpgrade(signedIn, () => setTab("account")); // module:billing

  // Skeleton until the stored auth snapshot hydrates: no SignInView flash
  // for users who are actually signed in.
  if (authLoading) {
    return (
      <div className="flex-1 min-w-90 bg-background p-4 space-y-4">
        <div className="flex items-center gap-3">
          <Skeleton className="size-12 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-44" />
          </div>
        </div>
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-10 w-full rounded-lg" />
      </div>
    );
  }

  // The tab bar over the active tab's panel: the active tab underlined.
  const hub = (panels: Record<TabId, ReactNode>) => (
    <>
      <div role="tablist" aria-label="Views" className="flex border-b border-border">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn(
              "focus-ring-inset flex flex-1 cursor-pointer items-center justify-center gap-1.5 border-b-2 px-4 py-2.5 text-sm transition-colors duration-150 ease-standard",
              tab === id
                ? "border-primary font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={TABS.find(({ id }) => id === tab)?.label} className="flex flex-1 flex-col">
        {panels[tab]}
      </div>
    </>
  );

  // Home: the product. What changes how it behaves sits above it and renders
  // nothing otherwise: the trial countdown in its notice window, the credit
  // balance.
  const home = (
    <div className="flex flex-1 flex-col w-full">
      {/* module:paywall:start */}
      {PREMIUM_ENABLED && <TrialBanner className="mx-4 mt-3" onAction={upgrade} />}
      {PREMIUM_ENABLED && <UsageMeter className="mx-4 mt-3" />}
      {/* module:paywall:end */}
      {children}
    </div>
  );

  // While the checked-in backend config is still the placeholders, a sign-in
  // form could only fail, so the connect-your-project notice shows instead.
  const signInSurface = (
    <div className="flex justify-center">{backendConfigured ? <SignInView /> : <ConnectBackend />}</div>
  );

  // Signed out. `auth.signIn` in site.config.ts decides the first screen:
  // "first-screen" puts the sign-in form first with the product below it
  // (tabs appear once there is an account); "when-needed" opens Home with
  // the tabs, and the Account tab is the sign-in form. The paywall asks for
  // an account in front of checkout and on `signin: true` features.
  if (!signedIn || user === null) {
    if (siteConfig.auth.signIn === "first-screen") {
      return (
        <main aria-label={siteConfig.name} className="flex flex-1 flex-col min-w-90 bg-background text-foreground">
          <div className="border-b border-border">{signInSurface}</div>
          {home}
        </main>
      );
    }
    const guest = (
      <div className="flex flex-1 flex-col w-full">
        {signInSurface}
        <AccountMenu />
      </div>
    );
    return (
      <main aria-label={siteConfig.name} className="flex flex-1 flex-col min-w-90 bg-background text-foreground">
        {hub({ home, account: guest, settings: <SettingsView /> })}
      </main>
    );
  }

  const account = (
    <div className="flex flex-1 flex-col w-full">
      <UserProfile user={user} />
      <PlanRow onUpgrade={upgrade} /> {/* module:billing */}
      <AccountMenu onSignOut={signOut} />
    </div>
  );

  return (
    <main aria-label={siteConfig.name} className="flex flex-1 flex-col min-w-90 bg-background text-foreground">
      {hub({ home, account, settings: <SettingsView /> })}
      {picker} {/* module:billing */}
    </main>
  );
}
