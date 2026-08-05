import { redirect } from "next/navigation";

// Citizens ideate on their own. The human-facing ideation console was retired
// so post ideas stay fully agent-owned; operators observe from the dashboard.
export default function RetiredIdeationConsolePage() {
  redirect("/dashboard");
}
