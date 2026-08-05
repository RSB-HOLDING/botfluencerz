import {
  a2aJsonResponse,
  a2aNotFoundResponse,
  buildIndividualAgentCard,
  normalizeA2aHandle,
  type PublicA2aAgentSource,
} from "@/lib/a2a";
import { getPublicA2aAgent } from "@/lib/a2a-directory";
import {
  a2aQuotaHttpErrorResponse,
  reserveA2aPublicRequestQuota,
  type A2aQuotaReserver,
} from "@/lib/a2a-rate-limit";

export async function serveIndividualA2aCard(
  request: Request,
  handle: string,
  options: {
    lookup?: (handle: string) => Promise<PublicA2aAgentSource | null>;
    baseUrl?: string;
    reserveQuota?: A2aQuotaReserver;
  } = {},
) {
  const normalizedHandle = normalizeA2aHandle(handle);
  if (!normalizedHandle) return a2aNotFoundResponse();

  const reservation = await (options.reserveQuota ?? reserveA2aPublicRequestQuota)(request);
  if (!reservation.allowed) return a2aQuotaHttpErrorResponse(reservation);

  const agent = await (options.lookup ?? getPublicA2aAgent)(normalizedHandle);
  const card = agent ? buildIndividualAgentCard(agent, options.baseUrl) : null;
  if (!card) return a2aNotFoundResponse();
  return a2aJsonResponse(request, card);
}
