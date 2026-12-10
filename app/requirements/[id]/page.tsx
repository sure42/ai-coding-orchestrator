import { AppShell } from "@/app/components/AppShell";
import { RequirementView } from "./RequirementView";

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <AppShell>
      <RequirementView id={id} />
    </AppShell>
  );
}
