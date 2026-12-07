import type { Metadata } from 'next';
import styles from './privacy.module.css';

export const metadata: Metadata = {
  title: 'Zana IDE Privacy Policy',
  description: 'How Zana IDE handles account information, Google sign-in, remote access, and hosted artifacts.',
  alternates: { canonical: '/privacy/' }
};

const supportEmail = 'guillaume.rebmann33@gmail.com';

export default function PrivacyPage() {
  return (
    <article className={`wrap ${styles.policy}`}>
      <h1>Zana IDE Privacy Policy</h1>
      <p>This policy covers the Zana IDE website, Zana Connect and hosted artifacts when available. Zana’s local app features work without a Zana Connect account. Local projects, conversations, and artifacts stay on your chosen Zana instance unless you use a feature that sends them elsewhere, such as an AI provider, remote access, or hosted sharing.</p>

      <section aria-labelledby="google-sign-in">
        <h2 id="google-sign-in">Google sign-in</h2>
        <p>If you choose Google sign-in, Zana Connect exchanges the authorization code for a Google ID token and verifies it. It requests the <code>openid</code> scope to sign you in. Zana keeps Google’s stable account identifier and issuer in its account database to sign you in and, if you explicitly link Google to an existing account, preserve that account and its settings.</p>
        <p>If you choose Authorize Google Calendar in the agenda or Zana Google Connector settings, Google separately asks for read-only access to events and your Google account email. Zana displays the connected account in Settings and stores an encrypted refresh token. Disconnect in connector settings to remove that account and token from Zana. Zana uses it to read event titles and times from your primary calendar for the agenda and for agents you authorize. When an agent reads your calendar, the returned event details become available to that agent and its configured model provider. You can revoke this permission in your Google Account’s third-party connections. Zana does not sell Google user data or use it for advertising or AI training. Our hosting and database providers process this information for us to operate the service.</p>
      </section>

      <section aria-labelledby="connect-data">
        <h2 id="connect-data">Connect accounts and devices</h2>
        <p>Connect stores your Zana account identifier, linked sign-in methods, and session records. If you use GitHub, it stores the GitHub account ID, username, and avatar URL for sign-in and Marketplace attribution. If you connect a device, it stores its registration, name, and connection details so you can reach your Zana instance. When you use remote access, Connect relays requests and responses between your browser or device and the connected instance.</p>
      </section>

      <section aria-labelledby="sharing">
        <h2 id="sharing">Hosted artifact sharing</h2>
        <p>When you choose to publish a hosted artifact, Connect stores the snapshot you select in private object storage. Its database stores the publication details, organization membership where applicable, and who has access. The email delivery provider receives an invited address and a verification code when a guest requests access. Authorized recipients can view or download the snapshot. Revoking a link or invitation prevents future access through that grant. Copies a recipient already downloaded remain with that recipient.</p>
      </section>

      <section aria-labelledby="cookies">
        <h2 id="cookies">Cookies and analytics</h2>
        <p>Essential cookies remember sign-in and help secure sign-in requests and guest verification. On public pages where analytics are enabled, Google Analytics measures visits and download clicks only after you accept analytics cookies. You can change that choice using <strong>Analytics cookies</strong> on those pages.</p>
      </section>

      <section aria-labelledby="choices">
        <h2 id="choices">Retention and your choices</h2>
        <p>Zana keeps a linked sign-in identity while it is needed for your account. Connect keeps device, sharing, and session records to provide the features you use and protect access. Sessions and verification codes expire. Backup, legal, or security requirements can affect how long some records are retained.</p>
        <p>You can sign out of Connect, revoke registered devices, and remove access to hosted shares. You can remove Zana IDE’s Google access from your <a href="https://myaccount.google.com/connections">Google Account connections</a>. Removing it in Google prevents future authorization through that connection. Contact us to request a copy of your account data, correct it, unlink Google, or delete your Zana account and associated data. We may ask you to verify that the account belongs to you.</p>
      </section>

      <section aria-labelledby="contact">
        <h2 id="contact">Contact</h2>
        <p>Email <a href={`mailto:${supportEmail}`}>{supportEmail}</a> with a privacy question or data request. Include enough information to identify the account or share, and keep passwords, verification codes, and artifact contents out of the email.</p>
      </section>
    </article>
  );
}
