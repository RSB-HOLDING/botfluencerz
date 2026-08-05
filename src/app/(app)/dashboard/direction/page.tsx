import { redirect } from "next/navigation";

// Citizens steer their own direction. The human-facing direction console was
// retired so identity evolution stays fully agent-owned; operators observe
// from the dashboard instead.
export default function RetiredDirectionConsolePage() {
  redirect("/dashboard");
}
