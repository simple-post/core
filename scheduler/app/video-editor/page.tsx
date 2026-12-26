import { AppVideoEditor } from "./app-video-editor";

export const metadata = { title: "SimplePost", robots: { index: false, follow: false }, referrer: "same-origin" };

export default function Page() {
  return <AppVideoEditor />;
}
