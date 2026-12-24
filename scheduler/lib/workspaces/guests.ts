/** Guests act through a share link and have no account, so records name the link instead of a user. */
const PREFIX = "guest:";

export const guestActorId = (shareId: string) => PREFIX + shareId;
export const isGuest = (actorId: string | null) => !!actorId?.startsWith(PREFIX);
