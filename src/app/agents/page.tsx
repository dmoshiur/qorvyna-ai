import type { Metadata } from "next";
import { Activity, ArrowRight, Bot, Check, GitBranch, ShieldCheck, Workflow } from "lucide-react";
import Link from "next/link";
import { InfoCard, PageCallout, PageHero, PublicSiteFrame, SectionHeading } from "@/components/marketing/public-site";
import styles from "@/components/marketing/public-site.module.css";

export const metadata: Metadata = {
  title: "AI Agents",
  description: "Plan bounded project work, follow agent progress, and review actions in QORVYNA.",
};

const steps = [
  { number: "01", title: "Describe the goal", text: "Give the agent a clear task and relevant project context." },
  { number: "02", title: "Review the plan", text: "See the proposed steps and the tools that may be used." },
  { number: "03", title: "Follow the run", text: "Track status, outputs, and provider availability as work proceeds." },
  { number: "04", title: "Approve the next action", text: "Review gated actions before the agent moves ahead." },
];

export default function AgentsPage() {
  return <PublicSiteFrame current="agents">
    <PageHero eyebrow="QORVYNA AGENT" title="Agents that show their work." description="Move a project task forward with a bounded run, visible progress, and clear review points for actions that need your approval." actionHref="https://chat.qorvyna.online/chat" actionLabel="Open QORVYNA" />
    <section className={styles.section}>
      <SectionHeading eyebrow="A CLEAR RUN" title="From task to review, one step at a time." description="Agent mode is designed to keep the task legible while work is happening. Connected providers and tools determine which steps are available." />
      <div className={styles.cardGrid}>
        {steps.map((step) => <article className={styles.infoCard} key={step.number}><p className={styles.cardLabel}>{step.number} / RUN STEP</p><h3>{step.title}</h3><p>{step.text}</p></article>)}
      </div>
    </section>
    <section className={styles.darkSection}>
      <div className={styles.darkInner}>
        <div className={styles.darkCopy}>
          <p className={styles.eyebrow}><span />AGENT RUN CONTROLS</p>
          <h2>Keep control of the moments that matter.</h2>
          <p>A project agent should make the next action understandable. QORVYNA records run status and keeps sensitive tool actions behind the workspace's permission and approval rules.</p>
          <div className={styles.compareRows}>
            <div><span className={styles.compareMark}><Check aria-hidden="true" /></span><p><b>Bounded task execution</b><small>Runs follow configured step and time limits.</small></p></div>
            <div><span className={styles.compareMark}><ShieldCheck aria-hidden="true" /></span><p><b>Review before sensitive actions</b><small>Actions with higher impact can require explicit approval.</small></p></div>
          </div>
          <Link href="/trust" className={styles.lightLink}>Read about controls<ArrowRight aria-hidden="true" /></Link>
        </div>
        <div className={styles.flowVisual} aria-label="Agent run status overview">
          <div className={styles.flowColumn}><span className={styles.flowIcon}><Bot aria-hidden="true" /></span><b>Task</b><small>Goal and context</small></div>
          <ArrowRight aria-hidden="true" className={styles.flowArrow} />
          <div className={styles.flowColumn}><span className={styles.flowIcon}><Activity aria-hidden="true" /></span><b>Run</b><small>Status and outputs</small></div>
          <ArrowRight aria-hidden="true" className={styles.flowArrow} />
          <div className={styles.flowColumn}><span className={styles.flowIcon}><GitBranch aria-hidden="true" /></span><b>Review</b><small>Next step is explicit</small></div>
          <div className={styles.flowCaption}><span /><span /><span />Plan · execute · inspect</div>
        </div>
      </div>
    </section>
    <section className={styles.section}>
      <SectionHeading eyebrow="BUILT FOR PROJECT WORK" title="Context stays close to the run." description="Keep a task connected to its workspace, prior activity, and the tools that can help move it forward." />
      <div className={styles.cardGrid}>
        <InfoCard icon={Workflow} label="ORCHESTRATION" title="Use the right execution path" description="Route a task through the configured agent and model providers with bounded retries and clear failure states." />
        <InfoCard icon={GitBranch} label="PROJECT CONTEXT" title="Connect tools when needed" description="Use repository and project integrations only when connected and allowed for the current account." />
        <InfoCard icon={ShieldCheck} label="RUN HISTORY" title="Return to what happened" description="Review run status and recorded outputs to understand the agent's progress and next steps." />
      </div>
    </section>
    <PageCallout title="Start with a real task." description="Open the workspace and choose an agent task that fits your current project." actionHref="https://chat.qorvyna.online/chat" actionLabel="Open the workspace" />
  </PublicSiteFrame>;
}
