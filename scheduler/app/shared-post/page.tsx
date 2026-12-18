import { GuestPreview } from "./guest-preview";
export const metadata = { title: "SimplePost", robots: { index: false, follow: false }, referrer: "no-referrer" };
export default function Page() {
  return <GuestPreview />;
}
