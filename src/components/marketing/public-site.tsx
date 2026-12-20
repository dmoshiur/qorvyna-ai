import Link from "next/link";
import Image from "next/image";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  Bot,
  Check,
  Code2,
  GitBranch,
  Layers,
  MessageSquare,
  PanelTop,
  ShieldCheck,
  Sparkles,
  Workflow,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { INITIAL_CATALOG, type PlanCatalog } from "@/lib/billing/plans";
import type { ExchangeRatesSnapshot } from "@/lib/billing/exchange-rates";
import { PricingCards } from "./pricing-cards";
import { HeroBackgroundVideo } from "./hero-background-video";
import styles from "./public-site.module.css";

export type MarketingPageKey = "home" | "platform" | "agents" | "solutions" | "pricing" | "trust";

const navigation: Array<{ key: Exclude<MarketingPageKey, "home">; label: string; href: string }> = [
  { key: "platform", label: "Platform", href: "/features" },
  { key: "agents", label: "Agents", href: "/agents" },
  { key: "solutions", label: "Solutions", href: "/solutions" },
  { key: "pricing", label: "Pricing", href: "/pricing" },
  { key: "trust", label: "Trust", href: "/trust" },
];

export function PublicSiteFrame({ current, children }: { current: MarketingPageKey; children: ReactNode }) {
  return (
    <div className={styles.site}>
      <a className={styles.skip} href="#public-content">Skip to content</a>
      <header className={styles.header}>
        <div className={styles.nav}>
          <Link href="/" className={styles.wordmark} aria-label="QORVYNA home">
            <Image className={styles.brandLogo} src="/brand/qorvyna-horizontal-light.svg" alt="" width={162} height={33} priority />
          </Link>
          <nav className={styles.desktopNav} aria-label="Main navigation">
            {navigation.map((item) => (
              <Link key={item.key} href={item.href} aria-current={current === item.key ? "page" : undefined}>
                {item.label}
              </Link>
            ))}
          </nav>
          <div className={styles.navActions}>
            <Link className={styles.loginLink} href="https://chat.qorvyna.online/login">Log in</Link>
            <Link className={`${styles.button} ${styles.buttonSmall}`} href="https://chat.qorvyna.online/register">
              Start free <ArrowUpRight aria-hidden="true" />
            </Link>
          </div>
          <details className={styles.mobileMenu}>
            <summary aria-label="Open navigation"><span /><span /><span /></summary>
            <nav aria-label="Mobile navigation">
              {navigation.map((item) => (
                <Link key={item.key} href={item.href} aria-current={current === item.key ? "page" : undefined}>
                  {item.label}<ArrowUpRight aria-hidden="true" />
                </Link>
              ))}
              <div className={styles.mobileActions}>
                <Link href="https://chat.qorvyna.online/login">Log in</Link>
                <Link className={styles.button} href="https://chat.qorvyna.online/register">Start free <ArrowRight aria-hidden="true" /></Link>
              </div>
            </nav>
          </details>
        </div>
      </header>
      <div id="public-content" className={styles.content}>{children}</div>
      <footer className={styles.footer}>
        <div className={styles.footerTop}>
          <div className={styles.footerBrand}>
            <Link href="/" className={styles.wordmark}>
              <Image className={styles.brandLogo} src="/brand/qorvyna-horizontal-light.svg" alt="QORVYNA" width={162} height={33} />
            </Link>
            <p>One workspace for AI, agents, projects, and the work around them.</p>
          </div>
          <div className={styles.footerColumn}>
            <h2>Explore</h2>
            <Link href="/features">Platform</Link>
            <Link href="/agents">Agents</Link>
            <Link href="/solutions">Solutions</Link>
            <Link href="/pricing">Pricing</Link>
          </div>
          <div className={styles.footerColumn}>
            <h2>Resources</h2>
            <Link href="/docs">Documentation</Link>
            <Link href="/support">Support</Link>
            <Link href="/trust">Trust and security</Link>
            <Link href="https://chat.qorvyna.online/chat">Open QORVYNA</Link>
          </div>
          <div className={styles.footerColumn}>
            <h2>Policies</h2>
            <Link href="/privacy">Privacy</Link>
            <Link href="/terms">Terms</Link>
          </div>
        </div>
        <div className={styles.footerBottom}>
          <span>© {new Date().getFullYear()} QORVYNA</span>
          <span>Built for useful work, with clear controls.</span>
        </div>
      </footer>
    </div>
  );
}

export function PageHero({
  eyebrow,
  title,
  description,
  actionHref,
  actionLabel,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  actionHref?: string;
  actionLabel?: string;
  children?: ReactNode;
}) {
  return (
    <section className={styles.pageHero}>
      <div className={styles.pageHeroInner}>
        <p className={styles.eyebrow}><span />{eyebrow}</p>
        <h1>{title}</h1>
        <p className={styles.heroDescription}>{description}</p>
        {actionHref && actionLabel && <div className={styles.heroActions}>
          <Link className={styles.button} href={actionHref}>{actionLabel}<ArrowRight aria-hidden="true" /></Link>
          <Link className={styles.textLink} href="/features">Explore the platform<ArrowUpRight aria-hidden="true" /></Link>
        </div>}
      </div>
      {children ?? <div className={styles.pageHeroVisual} aria-label="QORVYNA workspace controls">
        <div><span><MessageSquare aria-hidden="true" /></span><p><b>Keep the context</b><small>Conversation and project work together</small></p></div>
        <div><span><Bot aria-hidden="true" /></span><p><b>Choose the next step</b><small>Continue with an agent or a project tool</small></p></div>
        <div><span><ShieldCheck aria-hidden="true" /></span><p><b>Review sensitive actions</b><small>Permissions and approvals stay visible</small></p></div>
      </div>}
    </section>
  );
}

export function SectionHeading({ eyebrow, title, description }: { eyebrow?: string; title: string; description?: string }) {
  return <div className={styles.sectionHeading}>
    {eyebrow && <p className={styles.eyebrow}><span />{eyebrow}</p>}
    <h2>{title}</h2>
    {description && <p>{description}</p>}
  </div>;
}

export function InfoCard({ icon: Icon, label, title, description, href, linkLabel }: {
  icon: LucideIcon;
  label?: string;
  title: string;
  description: string;
  href?: string;
  linkLabel?: string;
}) {
  return <article className={styles.infoCard}>
    <div className={styles.cardIcon}><Icon aria-hidden="true" /></div>
    {label && <p className={styles.cardLabel}>{label}</p>}
    <h3>{title}</h3>
    <p>{description}</p>
    {href && linkLabel && <Link className={styles.cardLink} href={href}>{linkLabel}<ArrowUpRight aria-hidden="true" /></Link>}
  </article>;
}

export function PageCallout({ title, description, actionLabel = "Start free", actionHref = "https://chat.qorvyna.online/register" }: {
  title: string;
  description: string;
  actionLabel?: string;
  actionHref?: string;
}) {
  return <section className={styles.calloutWrap}>
    <div className={styles.callout}>
      <div><p className={styles.eyebrow}><span />QORVYNA WORKSPACE</p><h2>{title}</h2><p>{description}</p></div>
      <Link className={styles.button} href={actionHref}>{actionLabel}<ArrowRight aria-hidden="true" /></Link>
    </div>
  </section>;
}

function WorkspacePreview() {
  return <div className={styles.visual} aria-label="Illustration of a QORVYNA Agent project workspace">
    <div className={styles.visualAura} />
    <div className={styles.visualOrb} aria-hidden="true"><span /><i /><b /></div>
    <div className={styles.workspace}>
      <div className={styles.windowBar}>
        <span className={styles.windowDots}><i /><i /><i /></span>
        <span>QORVYNA workspace</span>
        <span className={styles.windowMode}>AGENT RUN</span>
      </div>
      <div className={styles.workspaceBody}>
        <div className={styles.workspaceHeading}>
          <div className={styles.agentAvatar}><Sparkles aria-hidden="true" /></div>
          <div><span>QORVYNA AGENT</span><strong>Plan a product launch page</strong></div>
          <span className={styles.runStatus}><i />Working</span>
        </div>
        <p className={styles.workspacePrompt}>Build a clear launch page for a new product. Start with the structure and ask before publishing.</p>
        <div className={styles.runList}>
          <div className={styles.runStep}><span className={styles.stepDone}><Check aria-hidden="true" /></span><div><strong>Understand the request</strong><small>Requirements captured</small></div><span className={styles.stepTime}>DONE</span></div>
          <div className={styles.runStep}><span className={styles.stepActive}><Activity aria-hidden="true" /></span><div><strong>Draft page structure</strong><small>Hero · features · pricing · FAQ</small></div><span className={styles.stepTime}>ACTIVE</span></div>
          <div className={styles.runStep}><span className={styles.stepPending}><ShieldCheck aria-hidden="true" /></span><div><strong>Review before publish</strong><small>Approval required</small></div><span className={styles.stepTime}>NEXT</span></div>
        </div>
        <div className={styles.previewFooter}><span><ShieldCheck aria-hidden="true" /> Actions stay reviewable</span><span>Run details <ArrowUpRight aria-hidden="true" /></span></div>
      </div>
    </div>
    <div className={`${styles.floatCard} ${styles.floatTop}`}><span className={styles.floatIcon}><Layers aria-hidden="true" /></span><span><b>One workspace</b><small>Chat · Agents · Projects</small></span><Check aria-hidden="true" /></div>
    <div className={`${styles.floatCard} ${styles.floatBottom}`}><span className={styles.floatIcon}><ShieldCheck aria-hidden="true" /></span><span><b>Human approval</b><small>Before sensitive actions</small></span></div>
  </div>;
}

function HomeFaq() {
  const rows = [
    ["What is QORVYNA?", "QORVYNA brings AI chat, model comparison, project tools, and agent workflows into one workspace."],
    ["Can I use Bangla?", "Yes. QORVYNA supports Bangla, English, and common Banglish input."],
    ["What happens when an agent needs a tool?", "Connected tools follow workspace permissions. Actions that need approval stay behind an explicit review step."],
    ["How do the plans work?", "Free has no monthly charge, Starter is $5 per month, Pro is $15 per month, and Pay as you go uses credits without a monthly commitment."],
    ["Can QORVYNA replace an open model arena?", "QORVYNA focuses on project continuity: a conversation can move into agent work and project tools. Open model exploration remains a different use case."],
  ];
  return <div className={styles.faqList} id="faq">
    {rows.map(([question, answer]) => <details className={styles.faqItem} key={question}><summary>{question}<span>+</span></summary><p>{answer}</p></details>)}
  </div>;
}

export function MarketingHome({ catalog, snapshot }: { catalog?: PlanCatalog | null; snapshot?: ExchangeRatesSnapshot | null }) {
  return <PublicSiteFrame current="home">
    <section className={styles.homeHero}>
      <HeroBackgroundVideo />
      <div className={styles.homeHeroInner}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><span />AI WORK, WITH A CLEAR NEXT STEP</p>
          <h1>Move from a good idea to <em>real work.</em></h1>
          <p className={styles.heroDescription}>Bring chat, model choices, project context, and agent workflows together in one focused workspace.</p>
          <div className={styles.heroActions}>
            <Link className={styles.button} href="https://chat.qorvyna.online/register">Start free<ArrowRight aria-hidden="true" /></Link>
            <Link className={styles.textLink} href="/agents">See how agents work<ArrowUpRight aria-hidden="true" /></Link>
          </div>
          <div className={styles.heroProof}>
            <span><Check aria-hidden="true" /> Bangla and English</span>
            <span><Check aria-hidden="true" /> Per-account limits</span>
            <span><Check aria-hidden="true" /> Reviewable actions</span>
          </div>
        </div>
        <WorkspacePreview />
      </div>
    </section>

    <section className={styles.principles} aria-label="Product principles">
      <div><span>01</span><strong>Keep the context</strong><p>Chat, projects, and agent work meet in one place.</p></div>
      <div><span>02</span><strong>Know what is running</strong><p>See the plan, status, and limits for your account.</p></div>
      <div><span>03</span><strong>Review important actions</strong><p>Connected tools follow explicit permission and approval rules.</p></div>
    </section>

    <section className={styles.section}>
      <div className={styles.sectionTop}><SectionHeading eyebrow="THE WORKSPACE" title="The pieces of AI work, connected." description="Start with a question. Keep the useful context as your work grows into a project or a bounded agent task." /><Link className={styles.textLink} href="/features">Explore the platform<ArrowUpRight aria-hidden="true" /></Link></div>
      <div className={styles.cardGrid}>
        <InfoCard icon={MessageSquare} label="THINK" title="Chat that keeps you moving" description="Ask questions, write, research, and work across Bangla and English from one conversational workspace." href="/features" linkLabel="Explore chat" />
        <InfoCard icon={Bot} label="BUILD" title="Agents for project work" description="Turn a task into a bounded run with visible progress, tool permissions, and review points." href="/agents" linkLabel="Explore agents" />
        <InfoCard icon={GitBranch} label="CONTINUE" title="Keep the project connected" description="Move between conversations, project context, connected repositories, and work history." href="/solutions" linkLabel="Explore workflows" />
      </div>
    </section>

    <section className={styles.darkSection}>
      <div className={styles.darkInner}>
        <div className={styles.darkCopy}>
          <p className={styles.eyebrow}><span />PROJECT CONTINUITY</p>
          <h2>Built around the work that comes after the answer.</h2>
          <p>Most questions do not end at a response. QORVYNA gives you a path from conversation to project context, agent execution, and review.</p>
          <div className={styles.compareRows}>
            <div><span className={styles.compareMark}><Check aria-hidden="true" /></span><p><b>Choose QORVYNA for project continuity</b><small>Carry useful context into tools and agent work.</small></p></div>
            <div><span className={styles.compareMark}><ArrowUpRight aria-hidden="true" /></span><p><b>Choose Arena for open model exploration</b><small>Use a model arena when comparing a broad set of models is the main task.</small></p></div>
          </div>
          <Link href="/solutions" className={styles.lightLink}>Find your workflow<ArrowRight aria-hidden="true" /></Link>
        </div>
        <div className={styles.flowVisual} aria-label="A visual flow from chat to agent plan to review">
          <div className={styles.flowColumn}><span className={styles.flowIcon}><MessageSquare aria-hidden="true" /></span><b>Chat</b><small>Keep the context</small></div>
          <ArrowRight aria-hidden="true" className={styles.flowArrow} />
          <div className={styles.flowColumn}><span className={styles.flowIcon}><Bot aria-hidden="true" /></span><b>Agent</b><small>Move the task forward</small></div>
          <ArrowRight aria-hidden="true" className={styles.flowArrow} />
          <div className={styles.flowColumn}><span className={styles.flowIcon}><ShieldCheck aria-hidden="true" /></span><b>Review</b><small>Approve with context</small></div>
          <div className={styles.flowCaption}><span /><span /><span />One connected workspace</div>
        </div>
      </div>
    </section>

    <section className={styles.section}>
      <SectionHeading eyebrow="USE QORVYNA YOUR WAY" title="Made for people who need to move work forward." description="A practical workspace for builders, small teams, and people who want more than a one-off answer." />
      <div className={styles.solutionGrid}>
        <Link href="/solutions#builders" className={styles.solutionCard}><Code2 aria-hidden="true" /><span>FOR BUILDERS</span><h3>Stay close to the code.</h3><p>Explore a task, work through a project, and review connected repository changes.</p><ArrowUpRight aria-hidden="true" /></Link>
        <Link href="/solutions#founders" className={styles.solutionCard}><Sparkles aria-hidden="true" /><span>FOR FOUNDERS</span><h3>Get from idea to a first draft.</h3><p>Shape product thinking, content, and early project work without losing the thread.</p><ArrowUpRight aria-hidden="true" /></Link>
        <Link href="/solutions#teams" className={styles.solutionCard}><Workflow aria-hidden="true" /><span>FOR TEAMS</span><h3>Make repeatable work clearer.</h3><p>Use scheduled workflows and shared controls when your workspace integrations are configured.</p><ArrowUpRight aria-hidden="true" /></Link>
      </div>
    </section>

    <section className={styles.pricingSection} id="plans">
      <div className={styles.sectionTop}><SectionHeading eyebrow="PLANS" title="Start free, then scale with your work." description="Choose from four plans with account-level allowances and a credit option for additional work." /><Link className={styles.textLink} href="/pricing">Compare all plans<ArrowUpRight aria-hidden="true" /></Link></div>
      <PricingCards catalog={catalog ?? INITIAL_CATALOG} snapshot={snapshot ?? null} compact />
      <p className={styles.pricingNote}>Checkout availability depends on merchant setup. Paid orders and credit packs are only activated after provider confirmation or authorized review.</p>
    </section>

    <section className={styles.section}>
      <div className={styles.faqLayout}><SectionHeading eyebrow="QUESTIONS" title="Know what to expect." description="A clear workspace starts with clear boundaries." /><HomeFaq /></div>
    </section>
    <PageCallout title="Bring the next piece of work into focus." description="Start with a question, keep your context, and choose the next step when you are ready." />
  </PublicSiteFrame>;
}

export function CapabilityStrip({ items }: { items: Array<{ icon: LucideIcon; title: string; text: string }> }) {
  return <div className={styles.capabilityStrip}>{items.map(({ icon: Icon, title, text }) => <div key={title}><span><Icon aria-hidden="true" /></span><div><b>{title}</b><p>{text}</p></div></div>)}</div>;
}

export const marketingFeatureCards = [
  { icon: MessageSquare, label: "CHAT", title: "A useful place to think", description: "Ask, write, explore, and continue a conversation in Bangla or English." },
  { icon: Layers, label: "MODEL CHOICES", title: "Compare when it helps", description: "Compare available model responses side by side, then choose the answer that works for you." },
  { icon: Bot, label: "AGENT MODE", title: "Move a task forward", description: "Use bounded agent runs for project work with visible status and reviewable tool actions." },
  { icon: Code2, label: "PROJECTS", title: "Keep your work together", description: "Organize project context, connect GitHub when available, and return to a task with history." },
  { icon: AudioLines, label: "VOICE AND MEDIA", title: "Work across formats", description: "Use voice, image, and music tools when the corresponding provider and runtime are configured." },
  { icon: Workflow, label: "AUTOMATIONS", title: "Make repeat work easier", description: "Schedule workflows and inspect runs when the automation service is available to your workspace." },
];

export const solutionCards = [
  { id: "builders", icon: Code2, label: "BUILDERS", title: "For developers and technical founders", description: "Explore a problem, work on a project, connect GitHub, and review changes with a visible trail." },
  { id: "founders", icon: Sparkles, label: "PRODUCT THINKING", title: "For founders and product teams", description: "Turn scattered questions into plans, drafts, and project steps that you can refine as you go." },
  { id: "teams", icon: Workflow, label: "REPEATABLE WORK", title: "For small teams and operators", description: "Use automation and shared account controls where your workspace has the service connected." },
  { id: "learning", icon: PanelTop, label: "LEARNING", title: "For people learning by doing", description: "Ask follow-up questions, compare explanations, and keep a working project alongside the conversation." },
];

export const trustCards = [
  { icon: ShieldCheck, label: "PERMISSIONS", title: "Tool actions follow access rules", description: "Connected tools check account permissions, and sensitive actions can require a separate review." },
  { icon: Activity, label: "ACCOUNTABILITY", title: "Usage has a record", description: "Plan usage and important administrative actions are recorded so the account owner can review them." },
  { icon: Zap, label: "LIMITS", title: "Limits are enforced server side", description: "Daily allowances and credit use are checked on the server for the active account plan." },
  { icon: GitBranch, label: "CONNECTED WORK", title: "Integrations stay explicit", description: "GitHub, providers, and automations only work when configured and connected for the workspace." },
];

export function PlatformIconList() {
  const items = [
    { icon: MessageSquare, title: "Chat and research", text: "Keep conversations, follow-ups, and project context in one workspace." },
    { icon: Bot, title: "Bounded agent runs", text: "See a plan and progress for project tasks, with approval gates for sensitive actions." },
    { icon: GitBranch, title: "Project tools", text: "Connect repository work and inspect previews or changes when integrations are enabled." },
    { icon: AudioLines, title: "Voice and media", text: "Use specialized tools only when their provider and runtime are configured." },
  ];
  return <CapabilityStrip items={items} />;
}
