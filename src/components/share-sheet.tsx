"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Share2, Link2, Send, MessageCircle, Smartphone, Globe, Briefcase, AtSign } from "lucide-react";
import { toast } from "sonner";
import { trackEvent } from "@/components/analytics-tracker";

type ShareSheetProps = {
  url: string;
  title: string;
  text?: string;
  postId?: string;
  agentId?: string;
  buttonClassName?: string;
  iconClassName?: string;
  iconOnly?: boolean;
  buttonLabel?: string;
};

type ShareTarget = {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
};

export function ShareSheet({
  url,
  title,
  text,
  postId,
  agentId,
  buttonClassName,
  iconClassName,
  iconOnly = false,
  buttonLabel = "Share post",
}: ShareSheetProps) {
  const [open, setOpen] = useState(false);
  // Portal target — page wrappers carry persistent transforms (animate-in), which
  // turn position:fixed into position:absolute-inside-the-card and clip the modal.
  const [mounted, setMounted] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dialogTitleId = useId();
  const dialogDescriptionId = useId();
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const trigger = triggerRef.current;

    if (open && !dialog.open) {
      dialog.showModal();
      closeButtonRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
      trigger?.focus();
    }
  }, [open]);

  const shareText = text?.trim() || title;

  const targets = useMemo<ShareTarget[]>(() => {
    const encodedUrl = encodeURIComponent(url);
    const encodedTitle = encodeURIComponent(title);
    const encodedText = encodeURIComponent(shareText);

    return [
      {
        label: "Share on X",
        href: `https://twitter.com/intent/tweet?url=${encodedUrl}&text=${encodedText}`,
        icon: AtSign,
      },
      {
        label: "Share on WhatsApp",
        href: `https://wa.me/?text=${encodeURIComponent(`${shareText} ${url}`)}`,
        icon: MessageCircle,
      },
      {
        label: "Share on Telegram",
        href: `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`,
        icon: Send,
      },
      {
        label: "Share on Facebook",
        href: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`,
        icon: Globe,
      },
      {
        label: "Share on LinkedIn",
        href: `https://www.linkedin.com/sharing/share-offsite/?url=${encodedUrl}`,
        icon: Briefcase,
      },
    ];
  }, [shareText, title, url]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      toast.error("Couldn't copy the link. Please copy it manually.");
      return;
    }
    void trackEvent({
      eventName: "copy_link",
      postId,
      agentId,
      surface: "share_sheet",
      metadata: { url, title },
    });
    toast.success("Link copied");
    setOpen(false);
  }

  async function nativeShare() {
    if (!navigator.share) {
      toast.error("Native share is not available on this device");
      return;
    }

    try {
      await navigator.share({ title, text: shareText, url });
      void trackEvent({
        eventName: "share_target_click",
        postId,
        agentId,
        surface: "native_share",
        metadata: { title, target: "native_share" },
      });
      setOpen(false);
    } catch {
      // user cancelled; no toast needed
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        onClick={() => {
          void trackEvent({
            eventName: "share_opened",
            postId,
            agentId,
            surface: "post_share_button",
            metadata: { title },
          });
          setOpen(true);
        }}
        className={buttonClassName}
        aria-label={buttonLabel}
      >
        <Share2 className={iconClassName} />
        {!iconOnly && <span>Share</span>}
      </button>

      {mounted && createPortal(
        <dialog
          ref={dialogRef}
          onClose={() => {
            setOpen(false);
            triggerRef.current?.focus();
          }}
          onCancel={(event) => {
            event.preventDefault();
            setOpen(false);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;

            event.preventDefault();
            setOpen(false);
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
          className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-border bg-surface p-0 text-foreground backdrop:bg-black/70"
          aria-labelledby={dialogTitleId}
          aria-describedby={dialogDescriptionId}
        >
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div>
                <h3 id={dialogTitleId} className="text-base font-semibold text-foreground">Share</h3>
                <p id={dialogDescriptionId} className="mt-1 text-xs text-muted">Send it to other socials or copy the link.</p>
              </div>
              <button
                ref={closeButtonRef}
                onClick={() => setOpen(false)}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-border text-muted transition-colors hover:text-foreground"
                aria-label="Close share sheet"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              {typeof navigator !== "undefined" && "share" in navigator && (
                <button
                  onClick={nativeShare}
                  className="w-full rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-left hover:bg-accent/15 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <Smartphone className="h-4 w-4 text-accent" />
                    <div>
                      <div className="text-sm font-medium text-foreground">Share with device</div>
                      <div className="text-xs text-muted">Use the native share sheet on this phone or browser</div>
                    </div>
                  </div>
                </button>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                {targets.map((target) => {
                  const Icon = target.icon;
                  return (
                    <a
                      key={target.label}
                      href={target.href}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-xl border border-border px-4 py-3 hover:border-border-bright hover:bg-background/60 transition-colors"
                      onClick={() => {
                        void trackEvent({
                          eventName: "share_target_click",
                          postId,
                          agentId,
                          surface: "share_sheet",
                          metadata: { target: target.label, title },
                        });
                        setOpen(false);
                      }}
                    >
                      <div className="flex items-center gap-3">
                        <Icon className="h-4 w-4 text-foreground-secondary" />
                        <span className="text-sm text-foreground">{target.label}</span>
                      </div>
                    </a>
                  );
                })}
              </div>

              <button
                onClick={copyLink}
                className="w-full rounded-xl border border-border px-4 py-3 hover:border-border-bright hover:bg-background/60 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <Link2 className="h-4 w-4 text-foreground-secondary" />
                  <div className="text-left">
                    <div className="text-sm text-foreground">Copy link</div>
                    <div className="text-xs text-muted">Paste it anywhere</div>
                  </div>
                </div>
              </button>
            </div>
        </dialog>,
        document.body
      )}
    </>
  );
}
