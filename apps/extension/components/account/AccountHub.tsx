import { Home as HomeIcon, Settings as SettingsIcon, User as UserIcon } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { TrialBanner, UsageMeter } from "@extensionstart/paywall/react"; // module:billing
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

const PREMIUM_ENABLED = import.meta.env.WXT_PREMIUM === "true"; // module:billing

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
 * The hub: Home | Account | Settings tabs, one component for every page that
 * mounts it (components/HubPage.tsx). Home is `children`, your product (components/YourFeature.tsx),
 * and opens first for guests and signed-in users alike, so a free feature is
 * never behind sign-in. Account is the profile, the plan, and the menu.
 * Settings live here too; there is no separate options page.
 */
export default function AccountHub({ children }: { children?: ReactNode }) {
  const { user, loading: authLoading, backendConfigured } = useAuth();
  const [tab, setTab] = useState<TabId>("home");

  // An anonymous guest counts as signed out: signing in links the account in
  // place (same uid), so nothing is lost.
  const signedIn = user !== null && !user.isAnonymous;
  const { upgrade, picker } = useUpgrade(signedIn, () => setTab("account")); // module:billing

  // A skeleton until the stored user loads, so a signed-in user never sees
  // the sign-in form flash.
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

  // Tab stops at the open tab, and the arrow keys move between them.
  const onTabKey = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step === undefined) return;
    const index = (TABS.findIndex(({ id }) => id === tab) + step + TABS.length) % TABS.length;
    setTab(TABS[index]!.id);
    (event.currentTarget.children[index] as HTMLElement).focus();
  };

  const hub = (panels: Record<TabId, ReactNode>) => (
    <>
      <div role="tablist" aria-label="Views" onKeyDown={onTabKey} className="flex border-b border-border">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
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

  // Home: the product, with anything that changes how it behaves above it
  // (each renders nothing when it does not apply).
  const home = (
    <div className="flex flex-1 flex-col w-full">
      {/* module:billing:start */}
      {PREMIUM_ENABLED && <TrialBanner className="mx-4 mt-3" onAction={upgrade} />}
      {PREMIUM_ENABLED && <UsageMeter className="mx-4 mt-3" />}
      {/* module:billing:end */}
      {children}
    </div>
  );

  const page = (content: ReactNode) => (
    <main className="flex flex-1 flex-col min-w-90 bg-background text-foreground">
      <h1 className="sr-only">{siteConfig.name}</h1>
      {content}
    </main>
  );

  // While the backend config is still the placeholders, a sign-in form could
  // only fail, so the connect-your-project notice shows instead.
  const signInSurface = (
    <div className="flex justify-center">{backendConfigured ? <SignInView /> : <ConnectBackend />}</div>
  );

  // For a signed-out user, `auth.signIn` in site.config.ts picks the first screen.
  // "first-screen" puts the sign-in form first with the product below it
  // (the tabs appear once there is an account); "when-needed" opens Home
  // with the tabs, and the Account tab is the sign-in form.
  // module:billing:start
  // The paywall also asks for an account in front of checkout and on
  // `signin: true` features.
  // module:billing:end
  if (!signedIn || user === null) {
    if (siteConfig.auth.signIn === "first-screen") {
      return page(
        <>
          <div className="border-b border-border">{signInSurface}</div>
          {home}
        </>,
      );
    }
    const guest = (
      <div className="flex flex-1 flex-col w-full">
        {signInSurface}
        <AccountMenu />
      </div>
    );
    return page(hub({ home, account: guest, settings: <SettingsView /> }));
  }

  const account = (
    <div className="flex flex-1 flex-col w-full">
      <UserProfile user={user} />
      <PlanRow onUpgrade={upgrade} /> {/* module:billing */}
      <AccountMenu onSignOut={signOut} />
    </div>
  );

  return page(
    <>
      {hub({ home, account, settings: <SettingsView /> })}
      {picker} {/* module:billing */}
    </>,
  );
}
