// =============================================================================
// QORVYNA documentation content — user-facing platform guides.
// Structured blocks rendered by the docs system (no markdown pipeline needed).
// =============================================================================

export type DocBlock =
  | { t: "p"; text: string }
  | { t: "h2"; text: string }
  | { t: "h3"; text: string }
  | { t: "ul"; items: string[] }
  | { t: "ol"; items: string[] }
  | { t: "callout"; tone: "info" | "warn" | "success"; text: string }
  | { t: "code"; lang: string; code: string };

export type DocSection = {
  slug: string;
  title: string;
  blocks: DocBlock[];
};

export const DOC_SECTIONS: DocSection[] = [
  {
    slug: "introduction",
    title: "Introduction",
    blocks: [
      { t: "p", text: "QORVYNA is a technology platform built around QORVYNA AI. It answers questions, helps you learn and write, and can work on projects in Agent mode. Connected devices, automation, hosting and cyber-safety tools are available where configured. It is a product of OKGS (https://okgs.info)." },
      { t: "callout", tone: "info", text: "QORVYNA is the current name of the platform. Older materials may still use the MATRIX name." },
      { t: "h2", text: "What QORVYNA does" },
      { t: "ul", items: [
        "AI: writing, explanations, study, planning, research and coding help, in English, বাংলা and Banglish, with voice input and file and image attachments.",
        "Agent: works on project files, runs configured checks and builds, and can publish when hosting is configured.",
        "Devices: pair supported hardware and companion apps where the service is configured.",
        "Automation: connect workflows from the configured automation provider.",
        "Projects: organize files, review changes, preview supported output and export project files.",
        "Integrations: connect supported services through the available connectors and review permissions before actions.",
        "Safety: scam guidance, reporting, courses, quizzes and certificates; screenshot analysis depends on a vision model being configured.",
      ]},
      { t: "callout", tone: "warn", text: "What is available depends on this deployment's configuration. A visible feature or connector is not proof that its provider credentials, hardware, publishing host or third-party account are ready." },
      { t: "h2", text: "Who it is for" },
      { t: "p", text: "QORVYNA provides AI assistance, project tools and learning features. Account eligibility and safety checks depend on the current service policy and your account." },
      { t: "callout", tone: "info", text: "QORVYNA supports English, বাংলা and Banglish. Language handling can vary by model and feature, especially in live voice." },
      { t: "h2", text: "How privacy works" },
      { t: "p", text: "This checkout uses self-hosted Supabase Auth and PostgreSQL behind server-side data-access routes. Some internal modules retain legacy Firebase-shaped names for compatibility; they do not mean Firebase is the active identity or database service. Review Privacy and Security for the limits of the protections described here." },
    ],
  },
  {
    slug: "getting-started",
    title: "Getting Started",
    blocks: [
      { t: "p", text: "Create an account using an enabled sign-in method on the login page. Available methods are controlled by the current deployment." },
      { t: "h2", text: "Create your account" },
      { t: "ol", items: [
        "Open QORVYNA and choose Create account.",
        "Choose Create account and enter the requested account details.",
        "Verify your email if the deployment requires email confirmation.",
        "Complete any onboarding steps shown for your account.",
      ]},
      { t: "h2", text: "Sign-in options" },
      { t: "p", text: "Email/password, Google and GitHub buttons are shown only when their providers are enabled by the auth deployment. A button being visible in a saved screenshot does not guarantee that provider setup is complete." },
      { t: "h2", text: "Sign in" },
      { t: "p", text: "Use an enabled sign-in method. If sign-in fails after an OAuth redirect, return to the login page and check that the provider is enabled and its callback URL matches the public QORVYNA URL." },
    ],
  },
  {
    slug: "account",
    title: "Account",
    blocks: [
      { t: "p", text: "Your sign-in identity is managed by the deployment's self-hosted Supabase Auth service. QORVYNA profile and product records are stored through the server-side PostgreSQL document adapter." },
      { t: "h2", text: "What you can change" },
      { t: "ul", items: [
        "Profile details that are enabled for your account — in Settings → Account.",
        "Password and available account security options — in Settings → Security.",
        "Notification preferences — in Settings → Notifications.",
        "Appearance (dark/light/system) — in Settings → Appearance.",
        "GitHub repository connection — in Settings → Integrations.",
      ]},
      { t: "h2", text: "Account changes" },
      { t: "p", text: "The fields you can edit depend on your account and deployment. Use the controls shown in Settings; contact support if an identity or verification field needs correction." },
      { t: "h2", text: "Delete your account" },
      { t: "p", text: "Use Settings → Privacy → Delete account if that control is available. Review the confirmation carefully. Deletion can affect account records and cannot be undone; contact support if the control is unavailable." },
    ],
  },
  {
    slug: "ai-assistant",
    title: "AI Assistant",
    blocks: [
      { t: "p", text: "QORVYNA Chat is an assistant for writing, learning, planning, research, technology and safe digital life. Requests go through the server-side AI gateway and use a configured provider/model route. Which route is available depends on deployment configuration." },
      { t: "h2", text: "What it can do" },
      { t: "ul", items: [
        "Explain difficult topics, improve writing, summarise material and build practical plans.",
        "Help with computers, phones, apps, AI, troubleshooting and source code.",
        "Read attached text and common source-code files, and analyse attached images and supported media through the private media route.",
        "Explain phishing, scams, privacy, malware and device security with calm defensive guidance.",
        "Reply naturally in English, বাংলা or Banglish.",
      ]},
      { t: "h2", text: "Who you are talking to" },
      { t: "p", text: "The assistant is QORVYNA AI. Model and provider selection can differ between Chat, Code and Agent, and can change with deployment settings or provider availability. Check the Models menu and Admin status for the current configured routes; do not assume a model is active from documentation alone." },
      { t: "h2", text: "What it won't do" },
      { t: "ul", items: [
        "Claim it opened, ran, tested, previewed, committed or deployed something when no real tool result exists.",
        "Help with harmful activity: credential theft, malware creation, account takeover, DDoS, phishing infrastructure or detection evasion.",
        "Invent reporting websites, phone numbers, citations, commits, files or test results.",
        "Ask for or repeat passwords, tokens, codes, private keys, ID numbers or payment details.",
      ]},
      { t: "callout", tone: "warn", text: "Even when a request sounds harmless ('just for a game'), QORVYNA refuses harmful cyber requests and redirects to defensive alternatives." },
      { t: "h2", text: "How your messages are protected" },
      { t: "p", text: "QORVYNA applies server-side safety and input handling, but you should avoid sending passwords, one-time codes, payment data or other secrets. Requests and attachments may be processed by the configured AI or storage providers; their policies also apply." },
    ],
  },
  {
    slug: "chat",
    title: "Chat",
    blocks: [
      { t: "p", text: "The chat is the heart of QORVYNA. Open /chat to start a new conversation or pick one from your history in the sidebar." },
      { t: "h2", text: "Conversation features" },
      { t: "ul", items: [
        "Streaming responses — replies appear progressively as they're generated.",
        "Stop generating — halt a response mid-stream.",
        "Retry and Regenerate — recover from errors or get a fresh answer.",
        "Copy button on every assistant message.",
        "Markdown, lists and code blocks rendered safely.",
        "Attach text/source files, images, audio or video. Chat media is uploaded to private THM Cloud storage through the server; image, audio and video support depends on the selected route. If an upload fails, the composer shows the exact reason and does not send a broken attachment.",
        "Switch between General Chat and Agent; existing conversations keep their original mode.",
        "Available model routes and account limits can vary; the Models menu shows what is configured.",
        "Rename, archive, export (JSON) and delete conversations.",
        "Search your conversations from the sidebar.",
      ]},
      { t: "h2", text: "History" },
      { t: "p", text: "Conversations are grouped by Today, Yesterday, Previous 7 days and Older. Each has a context menu with Rename, Archive and Delete. Archive hides it from the sidebar without deleting it." },
      { t: "h2", text: "Connect apps" },
      { t: "p", text: "Open + → Apps and choose an app. The first connection links your Activepieces account to QORVYNA; after it returns, choose Connect beside the app again to open that app's account setup. Activepieces manages each app's credentials. QORVYNA discovers enabled MCP tools and asks before a tool makes changes." },
      { t: "h2", text: "How context works" },
      { t: "p", text: "Long conversations are summarised, and the summary plus recent messages (not the whole transcript) are sent to the model. Safe memory facts about you (for example \"user is a beginner\") may be included. You can view and delete memories in Settings → Privacy." },
      { t: "h2", text: "Voice and media" },
      { t: "p", text: "Voice and image/video actions depend on the selected mode and configured providers. In live voice, QORVYNA may receive microphone audio and, if you choose to share it, camera frames. Review the voice dialog before starting; browser permissions are requested by the browser. Live voice does not automatically run Agent tools." },
    ],
  },
  {
    slug: "agent-mode",
    title: "Agent Mode",
    blocks: [
      { t: "p", text: "Chat answers in words. Agent mode does the work: it changes real project files, checks them, builds them and — when you ask — publishes them. The two are kept apart on purpose, so nothing is changed or published by accident and nothing is described as done when it was not." },
      { t: "h2", text: "Asking for real work" },
      { t: "ol", items: [
        "Choose Agent in the Chat / Agent switcher and say what you want: \"Build a portfolio site\", \"Update my project\", \"Change the design\", \"Add this feature\", \"Deploy it\". English, বাংলা and Banglish all work.",
        "The Agent plans, writes the files, validates and builds them, and shows each step as it really happens. You can stop it at any time.",
        "Open the workspace to see every file. A project that can be previewed opens in the live preview.",
        "If you asked it to publish, the public address appears only after the host reports the site live.",
      ]},
      { t: "h2", text: "Which model runs Agent tasks" },
      { t: "p", text: "Agent starts with the enabled administrator main gateway, then can fall back stage by stage to other configured coding-capable models that are currently available. It records model attempts in the build log and AgentOps. Provider rate limits, timeouts and output limits are respected; if no route can finish, the task pauses or fails with the saved files preserved." },
      { t: "p", text: "Generated HTML is checked for a complete document before it is saved. If a response ends mid-file, Agent continues it in bounded chunks; incomplete HTML is repaired or rejected before build and publish." },
      { t: "h2", text: "If you ask in Chat instead" },
      { t: "p", text: "Ask for the same kind of work in ordinary chat and nothing is sent to the AI. A card appears — Awaiting approval — with two choices: Run with Agent, which carries the request out for real, or Answer in chat instead, which gives you advice or code and changes nothing. If a chat reply ever sounds as if it changed your project, it is marked Text only, with a button to run the request properly." },
      { t: "h2", text: "How every task ends" },
      { t: "ul", items: [
        "Completed — the work was built and validated. \"Published\" is said only when there is a live address.",
        "Failed — something broke. The reason is shown and you can retry; files already saved stay in the project.",
        "Blocked — it cannot run until something else changes, for example no project was chosen or publishing is not set up. The obstacle and the next step are named.",
        "Awaiting approval — it is waiting for your go-ahead.",
      ]},
      { t: "h2", text: "Verified production example" },
      { t: "p", text: "On 2026-12-15, Agent repaired and published the Applex smartphone landing page. The local build and HTTP check passed, and the public URL returned HTTP 200: https://applex-phone-2026.thamjj13.top." },
      { t: "callout", tone: "info", text: "These states come from the record of the run, not from what the AI says about itself. Open Deployment details on any run to see its steps, changed files, checks and logs." },
      { t: "h2", text: "GitHub connection and push" },
      { t: "ol", items: [
        "Open the GitHub or repository connection area in Workspace and authorize the account.",
        "Review the generated files, repository, branch and commit message.",
        "Confirm the push or pull request action shown by the interface.",
        "Verify the commit or pull request in GitHub. An Agent response by itself is not proof that a push happened.",
      ]},
      { t: "callout", tone: "info", text: "GitHub integration requires an enabled OAuth configuration and repository permissions. Use Settings or Workspace to manage the connection." },
      { t: "h2", text: "Live Preview limits" },
      { t: "p", text: "Live Preview safely renders generated static HTML, CSS and JavaScript in a sandboxed frame. React, Next.js and other framework projects still need their real build/runtime; QORVYNA shows the source files instead of faking a framework preview." },
    ],
  },
  {
    slug: "agentops",
    title: "AgentOps",
    blocks: [
      { t: "p", text: "AgentOps records what QORVYNA Agent runs did so you can inspect progress, failures, tool activity, and runtime usage. Open Workspace → AgentOps Control Center, or open an Agent run's details." },
      { t: "h2", text: "What a run can show" },
      { t: "ul", items: [
        "Run status, mode, model route, timestamps, and recorded stage changes.",
        "Input and output token counts when the provider reports usage; some routes expose estimates or no usage data.",
        "Latency, tool calls, retries, failures, safety events, and approval state when those events were recorded.",
        "A trace with related spans and logs, subject to the configured retention and sampling settings.",
        "Evaluation runs and dataset comparisons when an operator has created the dataset and launched the evaluation.",
      ]},
      { t: "h2", text: "Reading cost and token figures" },
      { t: "p", text: "Token counts and cost are tied to the runs shown. Cost is labeled provider-reported or estimated from the configured model registry; an estimate is not an invoice, and missing provider usage is not proof of zero usage. QORVYNA has no verified token-savings percentage or ROI benchmark." },
      { t: "h2", text: "Storage and optional webhooks" },
      { t: "p", text: "AgentOps run records use the deployment's Supabase-backed PostgreSQL document adapter. The control center reports if persistence becomes volatile or degraded. An n8n completion webhook is optional and works only when the server has both its HTTPS webhook URL and signing secret configured; a status label alone does not prove an event was delivered." },
      { t: "callout", tone: "warn", text: "A trace or healthy status is not proof that an Agent task succeeded. Check the run's final state, validation results, changed files, and independently opened preview before calling a build complete." },
    ],
  },
  {
    slug: "temporary-chat",
    title: "Temporary Chat",
    blocks: [
      { t: "p", text: "Temporary Chat keeps the conversation out of the normal chat list and account history views. Open it from the sidebar or mobile navigation." },
      { t: "h2", text: "What temporary means" },
      { t: "ul", items: [
        "Temporary conversations never appear in your normal history or chat search.",
        "They never enter your long-term memory.",
        "They never create permanent summaries.",
        "Do not treat Temporary Chat as a secure deletion or retention guarantee. Avoid entering secrets; ask support about the deployment's retention policy.",
        "They are excluded from the permanent conversation export query.",
      ]},
      { t: "callout", tone: "warn", text: "Temporary mode changes how the app lists and uses a conversation; it does not mean upstream AI providers, server logs or backups instantly erase all copies." },
      { t: "h2", text: "When to use it" },
      { t: "p", text: "Use temporary chat for hypothetical questions, testing, or anything you'd rather not keep. Use normal chat when you want the conversation saved and searchable later." },
    ],
  },
  {
    slug: "screenshot-scanner",
    title: "Screenshot Scanner",
    blocks: [
      { t: "p", text: "The screenshot scanner is present, but image analysis requires a configured vision-capable route. The current default text route cannot analyse images, so the scanner may report that the capability is unavailable." },
      { t: "h2", text: "How to use it" },
      { t: "ol", items: [
        "Open /scanner.",
        "Drag & drop a screenshot, click to choose a file, or paste an image.",
        "QORVYNA accepts PNG, JPEG or WebP files up to 8 MB. The current client checks whether image analysis is supported before uploading.",
        "If a vision route is configured, the scanner can return an analysis. Otherwise copy the screenshot's text into Chat for a text-only review.",
      ]},
      { t: "h2", text: "When image analysis is available" },
      { t: "ul", items: [
        "Risk level — low, medium, high or critical.",
        "A risk estimate and explanation; automated findings can be wrong.",
        "What we found — suspicious indicators.",
        "Recommended actions and what NOT to do.",
        "Steps if you already clicked or shared information.",
        "Reporting options from verified resources only.",
      ]},
      { t: "callout", tone: "warn", text: "Automated image analysis can be wrong. Treat it as guidance, verify important claims independently, and involve a trusted person if there is immediate risk." },
      { t: "h2", text: "File rules" },
      { t: "p", text: "PNG, JPEG and WebP, up to 8 MB. Upload destination and access depend on configured storage. Do not upload identity documents or other highly sensitive files unless the service explicitly requires them." },
    ],
  },
  {
    slug: "scam-detection",
    title: "Scam Detection",
    blocks: [
      { t: "p", text: "QORVYNA helps you recognise scams before they hurt you. The Scam Library ( /scams ) documents the patterns scammers use, with verified sources." },
      { t: "h2", text: "Categories" },
      { t: "ul", items: [
        "Phishing — fake messages that steal passwords and codes.",
        "OTP scams — tricking you into sharing one-time codes.",
        "Fake jobs and tasks — 'easy money' that costs you.",
        "Investment and crypto scams — guaranteed profits that don't exist.",
        "Fake tech support — 'your device is infected' calls.",
        "Marketplace scams, social media scams, QR scams, malware scams, impersonation and giveaway scams.",
      ]},
      { t: "h2", text: "Risk levels" },
      { t: "p", text: "Analyses return a risk level: low (no clear indicators), medium (some suspicious patterns), high (strong scam indicators) or critical (immediate action recommended). Confidence expresses how strong the evidence is." },
      { t: "h2", text: "Reporting a scam" },
      { t: "p", text: "Use /report to file a private report, and follow the verified official resources for your country for formal reporting. QORVYNA never invents reporting websites." },
    ],
  },
  {
    slug: "reporting",
    title: "Reporting",
    blocks: [
      { t: "p", text: "When something goes wrong, reporting helps protect you and everyone else. QORVYNA separates three kinds of reporting:" },
      { t: "h2", text: "Platform report" },
      { t: "p", text: "The /report form sends a report to the QORVYNA support workflow. Include only details needed to explain the issue. Visibility and retention follow the deployment's server-side access policy." },
      { t: "h2", text: "Official reporting" },
      { t: "p", text: "For formal action, QORVYNA points you to verified official organisations — for example the FTC (US), Action Fraud (UK), Scamwatch (AU), the Canadian Anti-Fraud Centre, or the Digital Security Agency (BD). These are stored in the reporting resources database with verification timestamps." },
      { t: "callout", tone: "info", text: "QORVYNA never invents reporting URLs or phone numbers. Only verified resources are shown." },
      { t: "h2", text: "Platform reporting" },
      { t: "p", text: "Most apps (WhatsApp, Instagram, email providers) have built-in report buttons. Report the scam account there too — platforms can take it down." },
    ],
  },
  {
    slug: "courses",
    title: "Courses",
    blocks: [
      { t: "p", text: "QORVYNA includes structured courses that turn cyber safety into a curriculum. Each course has modules, lessons and quizzes." },
      { t: "h2", text: "Available courses" },
      { t: "ul", items: [
        "Cyber Safety Basics",
        "Phishing & Scam Detection",
        "Password & MFA Security",
        "Social Media Security",
        "Privacy & Digital Footprint",
        "Device Security",
        "Cybersecurity Fundamentals",
      ]},
      { t: "h2", text: "Progress" },
      { t: "p", text: "Open a course to see its modules and lessons. Mark lessons complete as you go — progress is stored per lesson and shown as a percentage. Quizzes are scored server-side in the database, so results can't be faked." },
      { t: "h2", text: "Completing a course" },
      { t: "p", text: "Finish every lesson and pass every quiz (60% or higher) to become eligible for a certificate." },
    ],
  },
  {
    slug: "certificates",
    title: "Certificates",
    blocks: [
      { t: "p", text: "Completing a course earns you a verifiable QORVYNA certificate issued by THAMJJ13.TOP White Hat Team." },
      { t: "h2", text: "How certificates work" },
      { t: "ol", items: [
        "Complete all lessons in a course.",
        "Pass all quizzes with the required score.",
        "QORVYNA issues a certificate with a unique ID (for example MATRIX-2026-AB12CD34).",
        "Find it on /certificates with its issue date and verification status.",
      ]},
      { t: "h2", text: "Public verification" },
      { t: "p", text: "Anyone can verify a certificate at /certificate/verify/:id. The public verification page shows only:" },
      { t: "ul", items: [
        "Certificate ID",
        "Course",
        "Display name",
        "Completion date",
        "Issued by (QORVYNA — THAMJJ13.TOP White Hat Team)",
        "Verification status",
      ]},
      { t: "callout", tone: "success", text: "Public verification never reveals email, phone, date of birth, address or school information." },
    ],
  },
  {
    slug: "security",
    title: "Security",
    blocks: [
      { t: "p", text: "The /security page gives you a live view of your account protection: your Cyber Safety Score, security events, active sessions and recommendations." },
      { t: "h2", text: "Cyber Safety Score" },
      { t: "p", text: "A 0–100 score computed server-side from real signals: email verification, age verification, two-factor authentication, completed lessons and certificates." },
      { t: "h2", text: "Recommendations" },
      { t: "ul", items: [
        "Enable MFA — the single most effective protection.",
        "Use a strong passphrase and never reuse passwords.",
        "Complete the security courses.",
        "Review active sessions and revoke devices you don't recognise.",
        "Turn on security alerts in notifications.",
      ]},
      { t: "h2", text: "Security events" },
      { t: "p", text: "Logins, password changes, MFA changes and verification events appear here. Only safe metadata is logged — never secrets." },
    ],
  },
  {
    slug: "privacy",
    title: "Privacy",
    blocks: [
      { t: "p", text: "QORVYNA is a product of OKGS. This deployment uses self-hosted Supabase Auth and PostgreSQL services. Internal compatibility modules may retain Firebase names; that is not evidence that Firebase Auth or Firestore is the active service." },
      { t: "h2", text: "What we store" },
      { t: "ul", items: [
        "Account and profile fields requested by the enabled sign-up flow.",
        "Conversations, memories, course progress, quiz results, certificates.",
        "Security events and notification preferences.",
        "Your scam reports (private to you and support).",
      ]},
      { t: "h2", text: "Sensitive information" },
      { t: "ul", items: [
        "Passwords are handled by the configured Supabase Auth service. Never paste passwords, OTPs or access tokens into chats or connector prompts.",
        "Do not submit identity or payment details unless a QORVYNA flow specifically requires them.",
      ]},
      { t: "h2", text: "How access is controlled" },
      { t: "p", text: "Application records are read and written through authenticated server routes and a private database RPC layer. This guide does not claim that every table has Row Level Security enabled; server authorization and deployment configuration remain important." },
      { t: "h2", text: "PII redaction before AI" },
      { t: "p", text: "Some routes apply safety checks and redaction, but automated filters are not perfect. Do not send passwords, one-time codes, private keys, identity numbers or payment details. Content sent to external AI and storage providers is also subject to those providers' policies." },
    ],
  },
  {
    slug: "data-memory",
    title: "Data & Memory",
    blocks: [
      { t: "p", text: "When memory is enabled for your account, QORVYNA may use saved context to make help more relevant. Review the memory controls in Settings → Privacy." },
      { t: "h2", text: "What memory stores" },
      { t: "p", text: "Memory is intended for useful preferences or learning context. Avoid relying on it to store important information or secrets." },
      { t: "h2", text: "Your controls (Settings → Privacy)" },
      { t: "ul", items: [
        "View Memory — see every saved fact.",
        "Delete Memory — remove individual facts.",
        "Disable Memory — stop new memories from being saved.",
        "Clear All Memory — wipe everything at once.",
        "Disable Chat History — new chats behave like temporary chats.",
      ]},
      { t: "h2", text: "Export your data" },
      { t: "p", text: "Settings → Privacy → Export my data downloads a JSON file with account and product records supported by the export route, including profile, conversations, progress, certificates and settings. Review the file before sharing it. It does not include authentication passwords." },
    ],
  },
  {
    slug: "models",
    title: "Models",
    blocks: [
      { t: "p", text: "QORVYNA can route Chat, Code and Agent tasks through different configured AI providers. The model menu and the live status page show what this deployment currently exposes." },
      { t: "h2", text: "Choose a model" },
      { t: "ol", items: [
        "Open Models in the chat header.",
        "Choose an available model or route. Options that are missing or unavailable depend on administrator configuration.",
        "Send a short prompt and check the response status if you need to confirm the route is working.",
      ]},
      { t: "h2", text: "Chat, Code and Agent routes" },
      { t: "p", text: "These modes can use separate provider settings. Agent mode is configured to use the Arena gateway; it does not silently replace Arena with the Chat or Code model. A provider outage, rate limit or missing key can still cause a task to fail." },
      { t: "callout", tone: "warn", text: "The model list is not a promise of uptime, speed, free usage or unlimited capacity. Provider quotas and credentials apply." },
    ],
  },
  {
    slug: "projects",
    title: "Projects & Workspace",
    blocks: [
      { t: "p", text: "Projects and Workspace hold the files QORVYNA's Agent works on. Use them to inspect generated changes, manage project files and export work." },
      { t: "h2", text: "Start or open a project" },
      { t: "ol", items: [
        "Open Projects or Workspace from the app navigation.",
        "Create a project or select one you already own.",
        "Choose Agent and describe the change. Confirm the project shown for the task before it edits files.",
        "Review the changed-file list and build/validation result when the task ends.",
      ]},
      { t: "h2", text: "Preview and publish" },
      { t: "p", text: "Preview support depends on the project's runtime. Static HTML/CSS/JavaScript can be rendered in the sandbox; framework projects require the configured build and hosting runtime. Detecting or creating a website does not publish it: QORVYNA publishes only after the request explicitly asks for publishing. A public URL is shown only when the hosting service reports a live deployment." },
      { t: "h2", text: "Keep a copy" },
      { t: "p", text: "Export project files or connect GitHub and review a commit or pull request before sending it. Do not assume an Agent task is backed up until you see the export or remote repository update." },
    ],
  },
  {
    slug: "voice",
    title: "Voice & Video",
    blocks: [
      { t: "p", text: "Voice controls are available in Chat where the deployment supports them. Live sessions can use microphone audio, and optionally camera frames, to respond conversationally." },
      { t: "h2", text: "Start a live session" },
      { t: "ol", items: [
        "Open Live voice & video from the chat controls.",
        "Choose whether to share the camera. Camera sharing is optional.",
        "Press Start and allow the browser microphone or camera permission when prompted.",
        "Speak naturally; end the session from its controls when finished.",
      ]},
      { t: "h2", text: "Hands-free local voice" },
      { t: "ol", items: [
        "Choose Continue, select Adaptive for Bengali and English detection (or choose a fixed language), then select Start voice.",
        "Speak normally. QORVYNA sends the turn automatically after a short pause, then listens again after its spoken reply.",
        "Use End conversation to finish; Stop is available while QORVYNA is thinking or speaking.",
      ]},
      { t: "h2", text: "What to expect" },
      { t: "ul", items: [
        "Live voice requires the deployment's Gemini Live configuration and network access. If it is not configured, the app reports that instead of starting a live session.",
        "Local voice uses Whisper for transcription, the configured small local model for replies, and Piper for speech when those server-PC services are online. It does not save recording audio.",
        "Adaptive mode leaves transcription language detection automatic. If it mishears a phrase, try the Bengali or English choice and speak again.",
        "Live voice is separate from chat history and does not run Agent tools. Avoid speaking secrets into the microphone.",
      ]},
    ],
  },
  {
    slug: "app-connections",
    title: "App Connections & MCP",
    blocks: [
      { t: "p", text: "QORVYNA can connect selected services to the assistant through MCP (Model Context Protocol). Activepieces provides an app catalog and runs its own connected-app credentials and actions." },
      { t: "h2", text: "Connect an app through Activepieces" },
      { t: "ol", items: [
        "In Chat, select the Connected apps plug icon beside the prompt box.",
        "Connect your Activepieces account if the connection step appears.",
        "Choose Connect beside the app you want and complete that app's own authorization in Activepieces.",
        "Return to QORVYNA and confirm the connector and its available tools show as connected.",
        "Ask QORVYNA to use the connector. Review each proposed action and approve it when prompted.",
      ]},
      { t: "h2", text: "What is and is not included" },
      { t: "ul", items: [
        "The number of apps shown by Activepieces depends on its installed pieces, deployment and your provider accounts; QORVYNA does not itself ship or certify 400+ native integrations.",
        "QORVYNA discovers tools exposed by your connected Activepieces account. A connection is not available until its provider authorization is complete.",
        "Read-only QORVYNA project tools, GitHub's limited read connector and optional Google connectors have separate configuration and permissions.",
        "Disconnect an integration in the connector panel or revoke its authorization in the provider account when you no longer need it.",
      ]},
      { t: "callout", tone: "warn", text: "Only approve actions you understand. External connector output is untrusted, and an integration can change or send data in the connected service." },
    ],
  },
  {
    slug: "automations",
    title: "Automations",
    blocks: [
      { t: "p", text: "The Automations area displays workflows available to the current deployment. Workflow execution depends on a connected automation provider and its own credentials." },
      { t: "h2", text: "Before using a workflow" },
      { t: "ul", items: [
        "Check the provider connection and workflow status in Automations.",
        "Review which trigger starts the workflow and which apps or data it can access.",
        "Run a safe test with non-sensitive data before enabling a production workflow.",
        "Disable the workflow in its provider when you no longer want it to run.",
      ]},
      { t: "callout", tone: "info", text: "A navigation item or webhook status does not prove that a workflow is configured. If the provider is disconnected or its webhook is missing, the automation will not run." },
    ],
  },
  {
    slug: "devices",
    title: "Devices & Family",
    blocks: [
      { t: "p", text: "Devices and Family provide account areas for pairing supported devices and managing approved family or guardian relationships. Available actions depend on account permissions and the device being online." },
      { t: "h2", text: "Pair a device" },
      { t: "ol", items: [
        "Open Devices and choose the supported pairing flow.",
        "Use the displayed QR code or pairing code in the companion app or device.",
        "Confirm that the device appears as paired before sending a control command.",
      ]},
      { t: "h2", text: "Connection limits" },
      { t: "p", text: "A paired device can still be offline, sleeping or unreachable. Check its last-seen and connection status. Only use controls for devices you own or are authorized to manage." },
    ],
  },
  {
    slug: "github",
    title: "GitHub & Code Delivery",
    blocks: [
      { t: "p", text: "Connect GitHub to move reviewed project changes into a repository. QORVYNA's project delivery controls are separate from ordinary Chat messages." },
      { t: "h2", text: "Push reviewed files" },
      { t: "ol", items: [
        "Connect GitHub from the GitHub/project integration area and authorize the account.",
        "Select the repository and branch, then inspect the files and commit details.",
        "Confirm the push. If a pull request flow is offered, review its target branch and contents before creating it.",
        "Open GitHub and verify the resulting commit or pull request exists.",
      ]},
      { t: "h2", text: "Important" },
      { t: "ul", items: [
        "A GitHub account connection does not automatically publish a website.",
        "Repository permissions, branch protection, provider availability and configured OAuth credentials can block a push.",
        "Never put access tokens, passwords or private keys in project files or prompts.",
      ]},
    ],
  },
  {
    slug: "hosting",
    title: "Hosting & Public URLs",
    blocks: [
      { t: "p", text: "Publishing is available only when the deployment has a working build worker and hosting route. QORVYNA should show a public URL only after the host confirms the release is live." },
      { t: "h2", text: "Publish a project" },
      { t: "ol", items: [
        "Open the project in Agent mode and request deployment after the files are ready.",
        "Review the build, validation and deployment status in the task details.",
        "Open the public URL from the completed release card and confirm the site loads over HTTPS.",
      ]},
      { t: "callout", tone: "warn", text: "A localhost or 127.0.0.1 preview is private to the machine running it. It is not a public site address. Custom domains also require DNS and host configuration." },
    ],
  },
  {
    slug: "admin-status",
    title: "Admin & Service Status",
    blocks: [
      { t: "p", text: "The admin area is for authorized operators. It can expose configuration and health information for providers, users and platform services." },
      { t: "h2", text: "Check an issue" },
      { t: "ol", items: [
        "Open the relevant Admin status or AI configuration panel.",
        "Check the provider or service status and recent error details.",
        "Confirm required environment settings exist on the server without sharing their values.",
        "Retry a small request after fixing configuration and confirm a successful result.",
      ]},
      { t: "callout", tone: "warn", text: "A green configuration indicator is not a complete end-to-end test. Verify the specific user action that was failing." },
    ],
  },
  {
    slug: "faq",
    title: "FAQ",
    blocks: [
      { t: "h2", text: "Is QORVYNA the same as MATRIX?" },
      { t: "p", text: "Yes. QORVYNA is the new name of the platform that was called MATRIX. Nothing about your account changed: the same sign-in, chats, projects, devices and certificates. Certificates issued earlier stay valid." },
      { t: "h2", text: "Which AI model does QORVYNA use?" },
      { t: "p", text: "Check the Models menu and live status page for the configured route. Chat, Code and Agent may use different providers; Agent tasks use the configured Arena gateway and can fail if that gateway is unavailable." },
      { t: "h2", text: "Why did the chat ask me to run my request with the Agent?" },
      { t: "p", text: "Because you asked for something that changes a real project, and a chat reply can only describe that. Choose Run with Agent to have it done, or Answer in chat instead if you only wanted advice." },
      { t: "h2", text: "Is QORVYNA free?" },
      { t: "p", text: "Pricing and account eligibility are set by the service operator. Check the current account page or terms for this deployment." },
      { t: "h2", text: "Why is a verification step shown?" },
      { t: "p", text: "Some account flows may request identity, age or guardian verification. Follow the explanation shown in that flow and contact support if you need to correct information or understand how it is handled." },
      { t: "h2", text: "Does QORVYNA see my passwords?" },
      { t: "p", text: "Passwords are handled by the configured Supabase Auth service. Do not put passwords or one-time codes into a message; automated detection is not a substitute for keeping secrets out of prompts." },
      { t: "h2", text: "What if the AI refuses my question?" },
      { t: "p", text: "QORVYNA answers harmless digital-life questions instead of blocking them. It only refuses clearly harmful operational cyber requests, and always suggests a defensive or legal alternative. You can ask naturally in English, বাংলা, or Banglish." },
      { t: "h2", text: "Can I delete everything?" },
      { t: "p", text: "Use Settings → Privacy → Delete account if the control is available. Review its confirmation and contact support if deletion fails. Some provider records, legal retention copies or backups may follow separate retention schedules." },
      { t: "h2", text: "Who is behind QORVYNA?" },
      { t: "p", text: "OKGS is the organization behind QORVYNA AI. Visit https://okgs.info to learn more." },
    ],
  },
  {
    slug: "safety",
    title: "Safety",
    blocks: [
      { t: "p", text: "QORVYNA is built to be a safe place — technically and emotionally. If something bad happened online, you are not in trouble and you are not alone." },
      { t: "h2", text: "I Need Help Now" },
      { t: "p", text: "The /emergency page gives immediate defensive steps for: a hacked account, a suspicious link you clicked, an OTP you shared, money lost, a compromised social account, suspicious software, online threats or blackmail, and exposed personal information." },
      { t: "h2", text: "Telling a trusted adult" },
      { t: "p", text: "For anything serious — especially threats, blackmail or money lost — tell a trusted adult immediately. QORVYNA can guide you, but adults and authorities can act." },
      { t: "h2", text: "The platform's rules" },
      { t: "ul", items: [
        "Defensive guidance only — no operational help for harmful activity.",
        "No judgment, no fear-based language — calm, clear steps.",
        "Prompt-injection attempts are defended: the assistant always stays QORVYNA.",
        "Safety controls are applied, but they are not perfect. Keep passwords, codes and private records out of prompts.",
      ]},
    ],
  },
];

export const DOC_INDEX = DOC_SECTIONS.map((s) => ({
  slug: s.slug,
  title: s.title,
  headings: s.blocks.filter((b): b is Extract<DocBlock, { t: "h2" | "h3" }> => b.t === "h2" || b.t === "h3").map((b) => b.text),
}));

export function getDocSection(slug: string): DocSection | undefined {
  return DOC_SECTIONS.find((s) => s.slug === slug);
}

export function docNav(slug: string): { prev: DocSection | null; next: DocSection | null } {
  const idx = DOC_SECTIONS.findIndex((s) => s.slug === slug);
  if (idx < 0) return { prev: null, next: null };
  return {
    prev: idx > 0 ? DOC_SECTIONS[idx - 1] : null,
    next: idx < DOC_SECTIONS.length - 1 ? DOC_SECTIONS[idx + 1] : null,
  };
}
