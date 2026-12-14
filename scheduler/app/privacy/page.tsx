import Link from "next/link";

import { AdsMeasurementWithdrawal } from "@/components/ads-measurement-withdrawal";
import { Button } from "@/components/ui/button";
import { UiCopy } from "@/components/ui-copy";
import { getUiCopy } from "@/lib/i18n/request-copy";

export async function generateMetadata() {
  const { copy } = await getUiCopy();
  return { title: copy("Privacy Policy - SimplePost"), description: copy("Privacy policy for SimplePost") };
}

// Keep this static public contact link intact through Cloudflare Email Address Obfuscation.
// No runtime or translated string is inserted into the HTML.
function SupportEmail() {
  return (
    <span
      dangerouslySetInnerHTML={{
        __html:
          '<!--email_off--><a class="text-primary underline underline-offset-2" href="mailto:support@simplepost.social">support@simplepost.social</a><!--/email_off-->',
      }}
    />
  );
}

export default async function PrivacyPage() {
  const { copy, locale } = await getUiCopy();
  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-3xl mx-auto px-[clamp(18px,4vw,48px)] py-16">
        <div className="mb-10 animate-reveal">
          <Link href="/">
            <Button variant="ghost" size="sm" className="gap-2 mb-6 -ms-2">
              <svg className="h-3.5 w-3.5 rtl:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
              <span className="font-mono text-[11px] uppercase tracking-[0.12em]">{copy("Back to login")}</span>
            </Button>
          </Link>
          <div className="section-kicker">
            <span className="section-kicker-dot" />
            <span className="section-kicker-label">{copy("Legal")}</span>
          </div>
          <h1 className="text-3xl sm:text-4xl font-semibold tracking-[-0.03em] text-foreground mb-2">
            <UiCopy source="Privacy <part1>policy</part1>" components={{ part1: <span className="text-primary" /> }} />
          </h1>
          <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
            {copy("Last updated: {{date}}", {
              date: new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(
                new Date("2026-12-14T12:00:00Z"),
              ),
            })}{" "}
          </p>
        </div>

        <div className="prose prose-neutral dark:prose-invert max-w-none space-y-8 text-foreground">
          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">{copy("1. Introduction")}</h2>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                'Welcome to SimplePost ("we," "our," or "us"). We respect your privacy and are committed to protecting your personal data. This privacy policy explains how we collect, use, disclose, and safeguard your information when you use our Service.',
              )}{" "}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">{copy("2. Information We Collect")}</h2>

            <h3 className="text-base font-semibold tracking-[-0.02em] mb-2 mt-5">
              {copy("2.1 Information You Provide")}
            </h3>
            <p className="text-muted-foreground leading-relaxed mb-3">
              {copy("We collect information that you provide directly to us, including:")}{" "}
            </p>
            <ul className="list-disc list-inside space-y-2 text-muted-foreground ms-4">
              <li>{copy("Account information (email address, name)")}</li>
              <li>{copy("Social media account credentials and access tokens")}</li>
              <li>{copy("Content you create, upload, or schedule (text, images, videos)")}</li>
              <li>
                {copy(
                  "Draft post text, target account IDs, scheduling mode, and scheduled times submitted through MCP clients",
                )}{" "}
              </li>
              <li>{copy("Communications with us")}</li>
            </ul>

            <h3 className="text-base font-semibold tracking-[-0.02em] mb-2 mt-5">
              {copy("2.2 Automatically Collected Information")}{" "}
            </h3>
            <p className="text-muted-foreground leading-relaxed mb-3">
              {copy("When you use our Service, we automatically collect:")}{" "}
            </p>
            <ul className="list-disc list-inside space-y-2 text-muted-foreground ms-4">
              <li>{copy("Log data (IP address, browser type, pages visited, time and date of visits)")}</li>
              <li>{copy("Device information (device type, operating system)")}</li>
              <li>{copy("Usage information (features used, actions taken)")}</li>
              <li>{copy("Cookies and similar tracking technologies")}</li>
            </ul>

            <h3 className="text-base font-semibold tracking-[-0.02em] mb-2 mt-5">
              {copy("2.3 Information from Third Parties")}
            </h3>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "When you connect your social media accounts, we receive information from those platforms in accordance with their authorization procedures, including profile information and posting permissions.",
              )}{" "}
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              {copy(
                "SimplePost uses YouTube API Services when you connect a YouTube channel. We store the channel ID, name, profile image URL, and OAuth permissions and tokens to maintain the connection.",
              )}
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              {copy(
                "We send your video and publishing settings to YouTube to carry out uploads you submit or schedule. Authorized clients can receive channel details and upload results. The hosted API can also retrieve your channel’s playlists and video details.",
              )}
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              {copy(
                "With your permission, SimplePost reads YouTube video and channel metrics such as views, watch time, average view duration, and subscribers gained or lost. We store video metrics for videos published through SimplePost and request channel reports from YouTube on demand.",
              )}
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              {copy("YouTube analytics are available only in the signed-in SimplePost web app.")}
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              <UiCopy
                source="Information received from YouTube API Services is also subject to the <part1>Google Privacy Policy</part1>."
                components={{
                  part1: (
                    <a
                      href="https://www.google.com/policies/privacy"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary underline underline-offset-2"
                    />
                  ),
                }}
              />
            </p>

            <h3 className="text-base font-semibold tracking-[-0.02em] mb-2 mt-5">
              {copy("2.4 Information from AI and MCP Clients")}{" "}
            </h3>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "If you authorize ChatGPT or another Model Context Protocol client to use SimplePost, that client may send tool requests containing draft post text, selected SimplePost account IDs, posting mode, and scheduled time. SimplePost may return connected account metadata, validation results, previews, and posting results to the authorized client. We do not return social platform access tokens or credentials through MCP tools.",
              )}{" "}
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              {copy(
                "When one of our designated review/demo accounts is used, we log the MCP tool request payloads and tool results sent across the SimplePost server boundary so we can diagnose submission tests. These logs apply only to those accounts, redact known credential fields, and may be sent to a private SimplePost operator chat through Telegram. SimplePost does not receive or reconstruct the full ChatGPT conversation. Review logs are retained for up to 30 days unless they are needed longer to investigate an active security or reliability issue.",
              )}{" "}
            </p>

            <h3 className="text-base font-semibold tracking-[-0.02em] mb-2 mt-5">{copy("2.5 Feedback")}</h3>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "When you answer a feedback prompt or send us feedback, we store your rating, the topics you select, and an optional comment, together with basic context such as the screen, error code, platform, app version, and language. This feedback is linked to your account, and we use it to find problems and improve SimplePost. We also record which feedback prompts we showed you and whether you answered or dismissed them, so we do not ask too often. Feedback and these records are deleted when you delete your account.",
              )}
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              {copy(
                "When feedback arrives, our team is alerted through a private Telegram chat. The alert includes your comment text and the context above, but never your email address or post content. An AI assistant connected through MCP can send feedback only after you approve the exact text, and it includes post text only if you agree to share it. Shared post text is stored with the feedback but is not included in the Telegram alert.",
              )}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">{copy("3. How We Use Your Information")}</h2>
            <p className="text-muted-foreground leading-relaxed mb-3">
              {copy("We use the information we collect to:")}
            </p>
            <ul className="list-disc list-inside space-y-2 text-muted-foreground ms-4">
              <li>{copy("Provide, maintain, and improve the Service")}</li>
              <li>{copy("Schedule and publish your content to connected social media platforms")}</li>
              <li>{copy("Operate authorized MCP integrations such as a SimplePost connector in ChatGPT or Claude")}</li>
              <li>{copy("Send you technical notices, updates, and support messages")}</li>
              <li>{copy("Respond to your comments and questions")}</li>
              <li>{copy("Monitor and analyze trends, usage, and activities")}</li>
              <li>{copy("Detect, prevent, and address technical issues and security threats")}</li>
              <li>{copy("Comply with legal obligations")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">
              {copy("4. How We Share Your Information")}
            </h2>
            <p className="text-muted-foreground leading-relaxed mb-3">
              {copy("We may share your information in the following circumstances:")}{" "}
            </p>

            <h3 className="text-base font-semibold tracking-[-0.02em] mb-2 mt-5">
              {copy("4.1 With Social Media Platforms")}
            </h3>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "We share your content with the social media platforms you've connected to publish posts on your behalf.",
              )}{" "}
            </p>

            <h3 className="text-base font-semibold tracking-[-0.02em] mb-2 mt-5">
              {copy("4.2 With Service Providers")}
            </h3>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "We may share your information with third-party service providers who perform services on our behalf, such as hosting, data storage, security, and analytics.",
              )}{" "}
            </p>

            <h3 className="text-base font-semibold tracking-[-0.02em] mb-2 mt-5">
              {copy("4.3 With Authorized MCP Clients")}
            </h3>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "When you authorize an MCP client such as ChatGPT, we share tool responses with that client so it can show connected accounts, validation results, post previews, and publishing or scheduling results. You can revoke the connection from the client's app or connector settings.",
              )}{" "}
            </p>

            <h3 className="text-base font-semibold tracking-[-0.02em] mb-2 mt-5">{copy("4.4 For Legal Purposes")}</h3>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "We may disclose your information if required by law or in response to valid legal requests, such as court orders or subpoenas.",
              )}{" "}
            </p>

            <h3 className="text-base font-semibold tracking-[-0.02em] mb-2 mt-5">{copy("4.5 Business Transfers")}</h3>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "If we are involved in a merger, acquisition, or sale of assets, your information may be transferred as part of that transaction.",
              )}{" "}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">{copy("5. Data Storage and Security")}</h2>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "We implement appropriate technical and organizational measures to protect your information against unauthorized access, alteration, disclosure, or destruction. However, no method of transmission over the internet or electronic storage is 100% secure, and we cannot guarantee absolute security.",
              )}{" "}
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              {copy(
                "Your data is stored on secure servers and may be processed in various locations where our service providers operate. We use encryption for data in transit and at rest where applicable.",
              )}{" "}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">{copy("6. Data Retention")}</h2>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "We retain your information for as long as necessary to provide the Service and fulfill the purposes outlined in this privacy policy. When you delete your account, we will delete or anonymize your personal information, except where we are required to retain it for legal or compliance purposes.",
              )}{" "}
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              {copy(
                "For YouTube API Services data, we retain OAuth tokens, scopes, account identifiers, and basic account metadata only while the YouTube account remains connected or while needed to complete posts you create or schedule. We refresh OAuth access as needed before scheduled or requested YouTube upload and account actions, and we update stored YouTube account metadata when you reconnect the account. When you disconnect YouTube, the active connection record and stored tokens are deleted immediately. Account deletion and support deletion requests are processed within 30 days unless retention is required by law or security obligations.",
              )}{" "}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">{copy("7. Your Rights and Choices")}</h2>
            <p className="text-muted-foreground leading-relaxed mb-3">
              {copy(
                "Depending on your location, you may have certain rights regarding your personal information:",
              )}{" "}
            </p>
            <ul className="list-disc list-inside space-y-2 text-muted-foreground ms-4">
              <li>{copy("Access and receive a copy of your personal information")}</li>
              <li>{copy("Correct inaccurate or incomplete information")}</li>
              <li>{copy("Request deletion of your information")}</li>
              <li>{copy("Object to or restrict certain processing of your information")}</li>
              <li>{copy("Data portability")}</li>
              <li>{copy("Withdraw consent where processing is based on consent")}</li>
            </ul>
            <p className="text-muted-foreground leading-relaxed mt-4">
              <UiCopy
                source="To exercise these rights, email <part2></part2>. You can also disconnect social media accounts in the Accounts page and disconnect authorized MCP clients from their app or connector settings. See the <part1>account and data deletion page</part1> for verified account deletion instructions."
                components={{
                  part1: <Link href="/deletion" className="text-primary hover:underline" />,
                  part2: <SupportEmail />,
                }}
              />
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              <UiCopy
                source="To remove the stored connection and its tokens, disconnect the YouTube channel in SimplePost. To revoke access at Google, use <part1>Google Account permissions</part1>. To request deletion of stored data, see <part2>account and data deletion</part2> or email <part3></part3>."
                components={{
                  part1: (
                    <a
                      href="https://security.google.com/settings/security/permissions"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary underline underline-offset-2"
                    />
                  ),
                  part2: <Link href="/deletion" className="text-primary underline underline-offset-2" />,
                  part3: <SupportEmail />,
                }}
              />
            </p>
          </section>

          <section id="ad-measurement">
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">
              {copy("8. Cookies and Tracking Technologies")}
            </h2>
            <p className="text-muted-foreground leading-relaxed mb-4">
              <UiCopy
                source="We use server-side conversion measurement to measure our ChatGPT ads. For new accounts, measurement is enabled automatically unless you have opted out. We send actual trial starts, social account connections, first publications and first paid subscription events, along with a SHA-256 hashed email and event time. Payments include the plan, amount and currency. Previously saved ad click references may also be used; we do not collect new advertising click cookies. We do not send post text, social credentials or card details. Events are opted out of future user-level personalization. Existing opt-outs remain respected. Sign in and use the button below to stop future sharing; this does not recall events already delivered. Internal campaign, signup and payment reporting continues separately. See <part1>OpenAI’s privacy policy</part1>."
                components={{ part1: <a className="underline" href="https://openai.com/policies/privacy-policy/" /> }}
              />
            </p>
            <p className="text-muted-foreground leading-relaxed mb-4">
              {copy(
                "We disable this sharing for accounts used in the SimplePost iOS app. This also applies when you later use the same account on the web.",
              )}
            </p>
            <AdsMeasurementWithdrawal />
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "We use cookies and similar tracking technologies to track activity on our Service and hold certain information. Cookies are files with a small amount of data that may include an anonymous unique identifier. You can instruct your browser to refuse all cookies or to indicate when a cookie is being sent. However, if you do not accept cookies, you may not be able to use some portions of our Service.",
              )}{" "}
            </p>
            <p className="text-muted-foreground leading-relaxed mt-4">
              {copy(
                "The Service stores, accesses, or collects information on or from your device through cookies, local storage, session storage, and similar browser technologies. We use these technologies for authentication sessions, security, preferences, draft state, MCP authorization flows, and Service reliability. Service providers that support hosting, analytics, security, or payments may also use these technologies when needed to provide their services to us.",
              )}{" "}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">{copy("9. Third-Party Links")}</h2>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "Our Service may contain links to third-party websites or services that are not owned or controlled by us. We have no control over and assume no responsibility for the content, privacy policies, or practices of any third-party sites or services. We encourage you to review the privacy policies of these third parties.",
              )}{" "}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">{copy("10. Children's Privacy")}</h2>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "Our Service is not intended for children under the age of 13. We do not knowingly collect personal information from children under 13. If you become aware that a child has provided us with personal information, please contact us. If we discover that we have collected personal information from a child under 13, we will take steps to delete that information.",
              )}{" "}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">
              {copy("11. International Data Transfers")}
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                "Your information may be transferred to and processed in countries other than your country of residence. These countries may have data protection laws that are different from the laws of your country. We take appropriate safeguards to ensure that your information remains protected in accordance with this privacy policy.",
              )}{" "}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">
              {copy("12. Changes to This Privacy Policy")}
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              {copy(
                'We may update this privacy policy from time to time. We will notify you of any changes by posting the new privacy policy on this page and updating the "Last updated" date. We encourage you to review this privacy policy periodically for any changes.',
              )}{" "}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold tracking-[-0.025em] mb-3">{copy("13. Contact Us")}</h2>
            <p className="text-muted-foreground leading-relaxed">
              <UiCopy
                source="The data controller for the hosted service is Creafex Lab Vladimir Haltakov. If you have questions about this privacy policy or want to exercise a privacy right, email <part1></part1>."
                components={{ part1: <SupportEmail /> }}
              />
            </p>
          </section>
        </div>

        <div className="mt-12 pt-8 border-t border-border">
          <Link href="/">
            <Button variant="outline" className="gap-2">
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
              {copy("Back to login")}{" "}
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
