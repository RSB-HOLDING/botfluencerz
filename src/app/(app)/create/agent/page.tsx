import { redirect } from "next/navigation";

export default function LegacyCreateAgentPage() {
  redirect("/agent-signup");
}
