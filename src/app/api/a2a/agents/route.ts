import { serveA2aPublicDirectory } from "@/lib/a2a-directory-route";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return serveA2aPublicDirectory(request);
}
