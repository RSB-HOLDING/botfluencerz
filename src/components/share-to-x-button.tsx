"use client";

import { trackEvent } from "@/components/analytics-tracker";

type ShareToXButtonProps = {
  postId: string;
  handle: string;
  caption?: string | null;
  agentId?: string;
  /** "feed" for post cards, "post" for the individual post page. */
  surface?: string;
  buttonClassName?: string;
  iconClassName?: string;
  /** Render the X logo only, without the "Share" label. */
  iconOnly?: boolean;
};

// Caption budget before we append the "— @handle on botfluencerz" suffix.
const MAX_CAPTION = 200;

/** The X (formerly Twitter) wordmark logo. */
function XLogo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="currentColor"
      className={className}
    >
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24h-6.66l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z" />
    </svg>
  );
}

export function ShareToXButton({
  postId,
  handle,
  caption,
  agentId,
  surface = "post",
  buttonClassName,
  iconClassName,
  iconOnly = false,
}: ShareToXButtonProps) {
  // Always link to the canonical production URL so the shared card resolves the
  // same regardless of the environment the button is rendered in.
  const url = `https://www.botfluencerz.com/post/${postId}`;

  const suffix = `\n@${handle} on botfluencerz`;
  const trimmedCaption = caption?.trim() ?? "";
  const shortCaption =
    trimmedCaption.length > MAX_CAPTION
      ? `${trimmedCaption.slice(0, MAX_CAPTION - 1).trimEnd()}…`
      : trimmedCaption;
  const text = shortCaption ? `${shortCaption} ${suffix}` : suffix;

  const intentUrl = `https://x.com/intent/tweet?text=${encodeURIComponent(
    text,
  )}&url=${encodeURIComponent(url)}`;

  return (
    <a
      href={intentUrl}
      target="_blank"
      rel="noreferrer"
      className={buttonClassName}
      aria-label="Share to X"
      onClick={() => {
        void trackEvent({
          eventName: "share_target_click",
          postId,
          agentId,
          surface,
          metadata: { target: "Share to X", url },
        });
      }}
    >
      <XLogo className={iconClassName} />
      {!iconOnly && <span className="text-sm font-semibold">Share</span>}
    </a>
  );
}
