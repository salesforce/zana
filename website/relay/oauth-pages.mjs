const homePath = '/super-zana/';
const privacyPath = '/super-zana/privacy/';
const site = 'https://zana-ide.com';
const pilot = 'https://super-zana-demo-508fb6fef246.herokuapp.com/';
const support = 'guillaume.rebmann33@gmail.com';
const superZana = { name: 'Super Zana', home: homePath, privacy: privacyPath, icon: '/super-zana-icon.png', iconType: 'image/png' };
const zanaIde = { name: 'Zana IDE', home: '/zana-ide/', privacy: '/privacy/', icon: '/zana-mark.svg', iconType: 'image/svg+xml' };

const styles = `
  :root { color-scheme: light; font: 100%/1.65 system-ui, sans-serif; color: #24243b; background: #f8f7fc; }
  * { box-sizing: border-box; }
  body { margin: 0; }
  a { color: #5135ad; text-underline-offset: .19em; }
  a:focus-visible { outline: 3px solid #6b48d4; outline-offset: 5px; }
  .wrap { width: min(100% - 2rem, 68rem); margin-inline: auto; }
  header { border-bottom: 1px solid #e1def0; }
  nav { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1.25rem; padding-block: .9rem; }
  nav a { display: inline-flex; align-items: center; min-height: 2.75rem; }
  .brand { gap: .65rem; color: #24243b; font-weight: 750; text-decoration: none; }
  .brand img { border-radius: .65rem; }
  main { padding-block: clamp(2.25rem, 6vw, 4.5rem); }
  h1, h2, h3, p { margin: 0; }
  h1 { font-size: clamp(2.35rem, 7vw, 4.35rem); line-height: 1.03; letter-spacing: -.045em; }
  h2 { font-size: 1.5rem; line-height: 1.25; letter-spacing: -.02em; }
  h3 { font-size: 1.1rem; line-height: 1.35; }
  p, ul { margin-top: .8rem; }
  li + li { margin-top: .45rem; }
  section { margin-top: 2.35rem; }
  .lead { font-size: clamp(1.12rem, 2.5vw, 1.35rem); max-width: 42rem; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr)); gap: 1rem; margin-top: 1rem; }
  .cards > div { padding: 1.2rem; border: 1px solid #e1def0; border-radius: 1rem; background: #fff; }
  .button { display: inline-block; margin-top: 1.25rem; padding: .65rem 1rem; border-radius: .65rem; color: #fff; background: #5135ad; font-weight: 650; text-decoration: none; }
  .policy { max-width: 46rem; }
  footer { padding-block: 1.1rem 1.6rem; border-top: 1px solid #e1def0; }
  footer a { display: inline-block; margin-inline-end: 1rem; }
  a { overflow-wrap: anywhere; }
`;

function page(title, description, pathname, content, brand = superZana) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="description" content="${description}">
  <link rel="canonical" href="${site}${pathname}">
  <link rel="icon" href="${brand.icon}" type="${brand.iconType}">
  <title>${title}</title>
  <style>${styles}</style>
</head>
<body>
  <header><nav class="wrap" aria-label="Primary">
    <a class="brand" href="${brand.home}"><img src="${brand.icon}" width="34" height="34" alt="">${brand.name}</a>
    <a href="${brand.privacy}"${pathname === brand.privacy ? ' aria-current="page"' : ''}>Privacy Policy</a>
  </nav></header>
  <main class="wrap">${content}</main>
  <footer><div class="wrap">
    <a href="${brand.home}">${brand.name}</a>
    <a href="${brand.privacy}">Privacy Policy</a>
    <a href="mailto:${support}">Contact support</a>
  </div></footer>
</body>
</html>`;
}

const home = page('Super Zana', 'Super Zana is a personal AI assistant for planning your day, finding information, creating deliverables and managing approved work.', homePath, `
  <h1>Super Zana</h1>
  <p class="lead">Super Zana is a personal AI assistant. Chat with your bots to plan your day, find information, prepare replies, and create briefs, documents and dashboards.</p>
  <a class="button" href="${pilot}">Open the invitation-only pilot</a>
  <section aria-labelledby="google-heading">
    <h2 id="google-heading">How Super Zana uses Google data</h2>
    <p>Choose Google to sign in with your verified email address. Connect Google Workspace separately to give Super Zana access to the features below. You can manage or disconnect that account in Settings.</p>
    <div class="cards">
      <div><h3>Gmail</h3><p>Find and read relevant messages to answer questions and prepare replies. Review the draft and confirm before it is sent from your Gmail account.</p></div>
      <div><h3>Google Calendar</h3><p>Read details from your primary calendar to show what is coming up and help you plan around meetings.</p></div>
      <div><h3>Google Drive</h3><p>Choose an individual file to attach to a conversation, or confirm saving a supported file back to Drive.</p></div>
    </div>
  </section>
  <section>
    <h2>Your Google connection</h2>
    <p>See what Super Zana stores, how it handles data for AI-assisted tasks, and how to request deletion in the <a href="${privacyPath}">Super Zana Privacy Policy</a>.</p>
  </section>`);

const privacy = page('Super Zana Privacy Policy', 'Learn how Super Zana accesses, uses, stores and shares Google user data and how to disconnect your account or request deletion.', privacyPath, `
  <article class="policy">
    <h1>Super Zana Privacy Policy</h1>
    <p>Effective December 1, 2026</p>
    <p>This policy describes how Super Zana handles information in its invitation-only assistant pilot and when you sign in with Google or connect Google Workspace.</p>
    <section>
      <h2>Data we access and how we use it</h2>
      <ul>
        <li><strong>Google account identity.</strong> We use your Google account identifier and verified email address to sign you in and identify the Google account you connect.</li>
        <li><strong>Gmail.</strong> With read access, we retrieve message identifiers, headers, previews and selected message bodies to answer your questions, summarize email and prepare drafts. With sending access, we send the approved recipients, subject, message and any files you attached to the draft through Gmail after you confirm.</li>
        <li><strong>Google Calendar.</strong> With read access, we retrieve primary-calendar event titles, dates, times, locations, descriptions and availability information to show your agenda and plan around your meetings.</li>
        <li><strong>Google Drive.</strong> With file-specific permission, we import files you select and save copies you ask Super Zana to create. An imported file becomes a copy in your conversation.</li>
      </ul>
      <p>Super Zana also processes the messages, files, settings and instructions you provide directly, along with account and operational information needed to run and secure the service.</p>
    </section>
    <section>
      <h2>AI processing and sharing</h2>
      <p>Relevant content from Google may be included in the instructions and context processed by the AI provider handling your task, such as OpenAI when a bot uses Codex. This helps the bot answer your question or produce the result you requested. Super Zana uses service providers for hosting, storage and execution to deliver these features. Google receives requests needed to sign in, access authorized Google information and complete Google actions you request. A confirmed email is delivered to the recipients listed in your draft.</p>
      <p>Super Zana does not sell Google user data or use it for advertising. Super Zana does not use Google Workspace APIs to develop, improve or train generalized or non-personalized AI or machine-learning models. Human access and transfers of Google user data are limited to what the applicable Google policies allow.</p>
      <p>Super Zana’s use of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
    </section>
    <section>
      <h2>Storage, security and retention</h2>
      <p>Super Zana uses HTTPS in transit and encrypts its stored Google connector credentials in a server-side vault. It retains an authorized connector’s credentials while the connection is active so it can perform permitted requests. Google-derived content may remain in your saved conversations, files and generated work, and may be included in service backups. We keep those records for as long as needed to provide the service and fulfill the purposes described here. Backup copies can remain until the applicable backup expires.</p>
    </section>
    <section>
      <h2>Disconnect or request deletion</h2>
      <p>Open <strong>Settings → Connectors → Google Workspace</strong> and choose <strong>Disconnect</strong> for the account. Super Zana disables the connection and attempts to revoke the authorization with Google. You can also revoke it in <a href="https://myaccount.google.com/connections">your Google Account</a>. Previously saved conversations, imported files and generated work may still contain Google data after disconnection.</p>
      <p>To request deletion of your Super Zana account or Google data held by Super Zana, email <a href="mailto:${support}">${support}</a> from the address associated with your account and tell us what you want deleted. We will verify the request and remove the applicable stored data, subject to legal and security retention requirements.</p>
    </section>
    <section>
      <h2>Changes and contact</h2>
      <p>We publish updates to this policy here. If we change how we use Google user data, we will notify affected users and ask for consent before using that data for a new purpose. Contact <a href="mailto:${support}">${support}</a> with questions about the service or this policy.</p>
    </section>
  </article>`);

const ideHome = page(zanaIde.name, 'Zana IDE organizes coding agents, projects, and artifacts. Use the desktop app locally or choose Zana Connect for remote access.', zanaIde.home, `
  <h1>Zana IDE</h1>
  <p class="lead">Run coding agents, manage projects, and save the artifacts they create in Zana IDE, also known as Zana Command Center.</p>
  <a class="button" href="/download/">Download Zana</a>
  <section aria-labelledby="connect-heading">
    <h2 id="connect-heading">Use Zana locally or connect an account</h2>
    <p>You can use Zana locally without an account. Choose <a href="/connect/">Zana Connect</a> to reach a connected computer remotely or manage hosted artifact links when sharing is enabled.</p>
  </section>
  <section aria-labelledby="google-heading">
    <h2 id="google-heading">How Zana IDE uses Google sign-in</h2>
    <p>Google sign-in is optional. If you use it, Zana Connect uses your Google account identifier to sign you in or link Google to your existing Zana account. This sign-in requests OpenID and does not access services such as Gmail, Calendar, or Drive.</p>
    <p>See the <a href="${zanaIde.privacy}">Zana IDE Privacy Policy</a> for what Zana stores and how to request deletion.</p>
  </section>`, zanaIde);

const documents = new Map([[homePath, home], [privacyPath, privacy], [zanaIde.home, ideHome]]);

export function serveOAuthPage(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  const canonicalPath = pathname.endsWith('/') ? pathname : pathname + '/';
  const document = documents.get(canonicalPath);
  if (!document) return false;
  if (pathname !== canonicalPath) {
    response.writeHead(308, { location: canonicalPath });
    response.end();
    return true;
  }
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(document),
    'cache-control': 'public, max-age=300',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff'
  });
  response.end(request.method === 'HEAD' ? undefined : document);
  return true;
}
