import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { db, getCurrentUser } from "@/lib/data";
import { getAdminPermissions } from "@/lib/server/queries";
import { adminRoleOf } from "@/lib/server/rpc";
import { AdminShell } from "@/components/admin/admin-shell";
import { AiConfigTabs } from "@/components/admin/ai-config-tabs";
import { LifecycleAdminPanel } from "@/components/admin/lifecycle-panel";

export const metadata: Metadata = { title: "Admin \u00b7 AI configuration" };

export default async function AdminAiPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const codes = await getAdminPermissions(db(), user.uid);
  const role = await adminRoleOf(db(), user.uid).catch(() => null);
  if (codes.length === 0) redirect("/chat");
  return (
    <AdminShell
      title="AI configuration"
      subtitle="Chat uses its configured gateway; Agent mode runs on this PC’s local Ollama model. Manage optional providers, image generation, sandbox access and per-user AI usage."
      role={role}
      codes={codes}
    >
      <AiConfigTabs />
      <LifecycleAdminPanel />
    </AdminShell>
  );
}
