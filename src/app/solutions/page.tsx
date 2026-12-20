import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { PageCallout, PageHero, PublicSiteFrame, SectionHeading, solutionCards } from "@/components/marketing/public-site";
import styles from "@/components/marketing/public-site.module.css";

export const metadata: Metadata = {
  title: "Solutions",
  description: "See how QORVYNA supports project work for builders, founders, teams, and learners.",
};

export default function SolutionsPage() {
  return <PublicSiteFrame current="solutions">
    <PageHero eyebrow="WORKFLOWS FOR REAL TASKS" title="Put your AI workspace to work." description="QORVYNA connects questions, project context, agent runs, and review so the next step is easier to find." actionHref="https://chat.qorvyna.online/register" actionLabel="Start free" />
    <section className={styles.section}>
      <SectionHeading eyebrow="WHO IT IS FOR" title="Start with the way you work." description="Choose a workflow that matches your work today. Add connected tools when you need them and when they are available to your account." />
      <div className={styles.solutionGrid}>
        {solutionCards.map(({ id, icon: Icon, label, title, description }) => <article className={styles.solutionCard} id={id} key={id}>
          <Icon aria-hidden="true" /><span>{label}</span><h3>{title}</h3><p>{description}</p>
          <ArrowUpRight aria-hidden="true" />
        </article>)}
      </div>
    </section>
    <section className={styles.darkSection}>
      <div className={styles.darkInner}>
        <div className={styles.darkCopy}>
          <p className={styles.eyebrow}><span />A SIMPLE WORKFLOW</p>
          <h2>Keep the task, context, and next action together.</h2>
          <p>Open a conversation, collect the useful project context, then decide whether to continue in chat, start a bounded agent run, or use a connected integration.</p>
          <div className={styles.compareRows}>
            <div><span className={styles.compareMark}>1</span><p><b>Think through the task</b><small>Ask questions and explore possible approaches.</small></p></div>
            <div><span className={styles.compareMark}>2</span><p><b>Move into project work</b><small>Bring the context into a project or agent run.</small></p></div>
            <div><span className={styles.compareMark}>3</span><p><b>Review what happened</b><small>Inspect outputs and approve gated actions.</small></p></div>
          </div>
          <Link href="/agents" className={styles.lightLink}>See the agent workflow<ArrowUpRight aria-hidden="true" /></Link>
        </div>
        <div className={styles.flowVisual} aria-label="A three step QORVYNA workflow">
          <div className={styles.flowColumn}><span className={styles.flowIcon}>01</span><b>Understand</b><small>Question and context</small></div>
          <span className={styles.flowArrow}>→</span>
          <div className={styles.flowColumn}><span className={styles.flowIcon}>02</span><b>Work</b><small>Chat, project, or agent</small></div>
          <span className={styles.flowArrow}>→</span>
          <div className={styles.flowColumn}><span className={styles.flowIcon}>03</span><b>Review</b><small>Result and next step</small></div>
          <div className={styles.flowCaption}><span /><span /><span />A clear path through the work</div>
        </div>
      </div>
    </section>
    <PageCallout title="Choose the next step for your work." description="Try QORVYNA with a project question or explore the available plans." actionHref="/pricing" actionLabel="View plans" />
  </PublicSiteFrame>;
}
