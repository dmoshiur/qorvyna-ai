import type { Metadata } from "next";
import { ArrowRight, AudioLines, Bot, Code2, GitBranch, Layers, MessageSquare, ShieldCheck, Workflow } from "lucide-react";
import Link from "next/link";
import { InfoCard, PageCallout, PageHero, PublicSiteFrame, SectionHeading, marketingFeatureCards } from "@/components/marketing/public-site";
import styles from "@/components/marketing/public-site.module.css";

export const metadata: Metadata = {
  title: "Platform",
  description: "Explore QORVYNA chat, model comparison, project tools, agent workflows, voice, and automation.",
};

export default function FeaturesPage() {
  return <PublicSiteFrame current="platform">
    <PageHero eyebrow="THE PLATFORM" title="One workspace for the steps around AI." description="Use chat to think, compare available models when it helps, and carry useful context into project and agent work." actionHref="https://chat.qorvyna.online/register" actionLabel="Start free" />
    <section className={styles.section}>
      <SectionHeading eyebrow="WHAT YOU CAN DO" title="A set of tools that work together." description="Start small with a conversation. Bring in a project or a connected tool when the task calls for it." />
      <div className={styles.cardGrid}>
        {marketingFeatureCards.map((item) => <InfoCard key={item.title} icon={item.icon} label={item.label} title={item.title} description={item.description} />)}
      </div>
    </section>
    <section className={styles.darkSection}>
      <div className={styles.darkInner}>
        <div className={styles.darkCopy}>
          <p className={styles.eyebrow}><span />FROM QUESTION TO PROJECT</p>
          <h2>Keep the useful work close to the conversation.</h2>
          <p>QORVYNA keeps the key parts of project work available together: conversations, workspace context, connected tools, and records of agent runs.</p>
          <Link href="https://chat.qorvyna.online/chat" className={styles.lightLink}>Open the workspace<ArrowRight aria-hidden="true" /></Link>
        </div>
        <div className={styles.flowVisual} aria-label="QORVYNA platform capabilities">
          <div className={styles.flowColumn}><span className={styles.flowIcon}><MessageSquare aria-hidden="true" /></span><b>Chat</b><small>Ask and explore</small></div>
          <ArrowRight aria-hidden="true" className={styles.flowArrow} />
          <div className={styles.flowColumn}><span className={styles.flowIcon}><Layers aria-hidden="true" /></span><b>Project</b><small>Keep the context</small></div>
          <ArrowRight aria-hidden="true" className={styles.flowArrow} />
          <div className={styles.flowColumn}><span className={styles.flowIcon}><ShieldCheck aria-hidden="true" /></span><b>Review</b><small>Choose what runs</small></div>
          <div className={styles.flowCaption}><span /><span /><span />Context · tools · review</div>
        </div>
      </div>
    </section>
    <section className={styles.section}>
      <SectionHeading eyebrow="CONNECTED CAPABILITIES" title="More than a chat box." description="Bring together different kinds of work while keeping every service and integration explicit." />
      <div className={styles.capabilityStrip}>
        <div><span><Bot aria-hidden="true" /></span><div><b>Agent workflows</b><p>Visible plans and bounded project tasks with reviewable actions.</p></div></div>
        <div><span><GitBranch aria-hidden="true" /></span><div><b>Developer tools</b><p>GitHub and project actions when connected for your account.</p></div></div>
        <div><span><AudioLines aria-hidden="true" /></span><div><b>Voice and media</b><p>Provider-backed tools shown according to current availability.</p></div></div>
        <div><span><Workflow aria-hidden="true" /></span><div><b>Automation</b><p>Scheduled workflows with visible run history when configured.</p></div></div>
        <div><span><Code2 aria-hidden="true" /></span><div><b>Project continuity</b><p>Move from an answer to a working project without losing context.</p></div></div>
      </div>
    </section>
    <PageCallout title="See how the pieces fit your workflow." description="Explore an agent run or compare plans before you start." actionHref="/agents" actionLabel="Explore agents" />
  </PublicSiteFrame>;
}
