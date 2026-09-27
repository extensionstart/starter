import { LogOut, HelpCircle, Mail, Copy, Check } from "lucide-react";
import { useState } from "react";
import { ListItem } from "@extensionstart/ui";
import { siteConfig } from "@/site.config";

interface AccountMenuProps {
  /** Omitted for guests: there is nothing to sign out of. */
  onSignOut?: () => void;
}

/** Your help center or docs; empty hides the item (never someone else's site). */
const helpUrl: string = siteConfig.urls.docs;

/**
 * The Account tab's menu as M3 one-line list items (56px, 24px icons): help,
 * the support email (a click copies it), and sign out, under a divider.
 */
export default function AccountMenu({ onSignOut }: AccountMenuProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyEmail = () => {
    navigator.clipboard.writeText(siteConfig.supportEmail).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      },
      (error: unknown) => console.error("Copying the support email failed:", error),
    );
  };

  return (
    <nav aria-label="Account menu" className="border-t border-border py-2">
      {helpUrl && (
        <ListItem
          leading={<HelpCircle aria-hidden="true" />}
          headline="Help & support"
          onClick={() => {
            window.open(helpUrl, "_blank");
          }}
        />
      )}
      <ListItem
        leading={<Mail aria-hidden="true" />}
        headline={siteConfig.supportEmail}
        trailing={
          copied ? (
            <span className="flex items-center gap-1 text-sm text-success-foreground">
              <Check className="size-5" aria-hidden="true" />
              Copied
            </span>
          ) : (
            <Copy className="size-5" aria-hidden="true" />
          )
        }
        onClick={handleCopyEmail}
      />
      {onSignOut && <ListItem leading={<LogOut aria-hidden="true" />} headline="Sign out" onClick={onSignOut} />}
    </nav>
  );
}
