import { ListItem } from "@extensionstart/ui";

interface UserProfileProps {
  user: {
    displayName?: string | null;
    email?: string | null;
    photoURL?: string | null;
  };
}

/** The signed-in account as a two-line list item: a 40px avatar, the name, the email. */
export default function UserProfile({ user }: UserProfileProps) {
  const name = user.displayName || user.email || "Account";
  const initial = name.trim().charAt(0).toUpperCase();
  return (
    <ListItem
      leading={
        user.photoURL ? (
          <img src={user.photoURL} alt="" className="size-10 rounded-full" />
        ) : (
          /* Bundled fallback: initials, no network fetch for a stock image. */
          <span
            aria-hidden="true"
            className="grid size-10 place-items-center rounded-full bg-secondary text-base font-medium text-secondary-foreground"
          >
            {initial}
          </span>
        )
      }
      headline={name}
      supporting={user.displayName && user.email ? user.email : undefined}
    />
  );
}
