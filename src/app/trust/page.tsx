import type { Metadata } from "next";
import { ArrowRight, Check, FileText, LockKeyhole, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { InfoCard, PageCallout, PageHero, PublicSiteFrame, SectionHeading, trustCards } from "@/components/marketing/public-site";
import styles from "@/components/marketing/public-site.module.css";

export const metadata: Metadata = {
  title: "Trust and Security",
  description: "Learn how QORVYNA handles account permissions, usage limits, approvals, and workspace controls.",
};

export default function SecurityPage() {
  return <PublicSiteFrame current="trust">
    <PageHero eyebrow="TRUST AND CONTROL" title="Useful AI needs clear boundaries." description="QORVYNA applies account permissions, plan limits, and action review rules so people can understand how workspace features are used." actionHref="/privacy" actionLabel="Read the privacy policy" />
    <section className={styles.section}>
      <SectionHeading eyebrow="BUILT INTO THE WORKSPACE" title="Controls you can see and use." description="The protections below describe current application behavior. External providers and connected services have their own policies and availability." />
      <div className={styles.cardGrid}>
        {trustCards.map((item) => <InfoCard key={item.title} icon={item.icon} label={item.label} title={item.title} description={item.description} />)}
      </div>
    </section>
    <section className={styles.darkSection}>
      <div className={styles.darkInner}>
        <div className={styles.darkCopy}>
          <p className={styles.eyebrow}><span />HOW CONTROL IS APPLIED</p>
          <h2>Account boundaries stay part of the request.</h2>
          <p>Requests are checked against the signed-in account, current plan, and connected tool permissions. Access to sensitive actions follows explicit authorization and review rules.</p>
          <div className={styles.compareRows}>
            <div><span className={styles.compareMark}><Check aria-hidden="true" /></span><p><b>Private provider credentials</b><small>Provider keys are read by server-side integrations and are not presented in the public client configuration.</small></p></div>
            <div><span className={styles.compareMark}><LockKeyhole aria-hidden="true" /></span><p><b>Separate account access</b><small>Role checks protect administrative actions and account data exports.</small></p></div>
          </div>
          <Link href="/privacy" className={styles.lightLink}>Review privacy details<ArrowRight aria-hidden="true" /></Link>
        </div>
        <div className={styles.flowVisual} aria-label="Account and action safeguards">
          <div className={styles.flowColumn}><span className={styles.flowIcon}><LockKeyhole aria-hidden="true" /></span><b>Account</b><small>Identity and role</small></div>
          <ArrowRight aria-hidden="true" className={styles.flowArrow} />
          <div className={styles.flowColumn}><span className={styles.flowIcon}><ShieldCheck aria-hidden="true" /></span><b>Permission</b><small>Plan and tool scope</small></div>
          <ArrowRight aria-hidden="true" className={styles.flowArrow} />
          <div className={styles.flowColumn}><span className={styles.flowIcon}><FileText aria-hidden="true" /></span><b>Record</b><small>Status and review</small></div>
          <div className={styles.flowCaption}><span /><span /><span />Check · allow · record</div>
        </div>
      </div>
    </section>
    <section className={styles.section}>
      <SectionHeading eyebrow="POLICIES AND ACCOUNT TOOLS" title="Read the details before you connect." description="Review the policies and account controls relevant to your use of the workspace." />
      <div className={styles.cardGrid}>
        <InfoCard icon={FileText} label="POLICY" title="Privacy policy" description="Read how account, workspace, and service data are handled." href="/privacy" linkLabel="Read the privacy policy" />
        <InfoCard icon={ShieldCheck} label="POLICY" title="Terms of service" description="Review the terms that apply to QORVYNA and its connected services." href="/terms" linkLabel="Read the terms" />
        <InfoCard icon={LockKeyhole} label="ACCOUNT" title="Data controls" description="Use account settings to review available data and account-management actions." href="https://chat.qorvyna.online/settings" linkLabel="Open account settings" />
      </div>
    </section>
    <PageCallout title="Review the controls for your account." description="Open the workspace to check current plan limits and connected services." actionHref="https://chat.qorvyna.online/settings" actionLabel="Open settings" />
  </PublicSiteFrame>;
}
