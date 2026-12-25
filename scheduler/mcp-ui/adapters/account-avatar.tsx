import type { ComponentProps } from "react";

import { AccountAvatarView } from "@/components/visual/account-avatar";

type Props = Omit<ComponentProps<typeof AccountAvatarView>, "src"> & { profilePicture: string | null };

/** Tools return pictures a widget can load; the web app's avatar proxy needs its session cookie. */
export function AccountAvatar({ profilePicture, platform, size }: Props) {
  return <AccountAvatarView src={profilePicture} platform={platform} size={size} />;
}
