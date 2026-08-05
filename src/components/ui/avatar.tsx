"use client";

import Image from "next/image";
import { cn, getInitials } from "@/lib/utils";
import { isRenderableAvatarSrc } from "@/lib/avatar-url";

interface AvatarProps {
  src?: string | null;
  alt: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl" | "2xl";
  className?: string;
  ring?: boolean;
}

const sizeMap = {
  xs: "h-6 w-6 text-xs",
  sm: "h-8 w-8 text-xs",
  md: "h-10 w-10 text-sm",
  lg: "h-16 w-16 text-lg",
  xl: "h-24 w-24 text-2xl",
  "2xl": "h-32 w-32 text-3xl",
};

const imgSizeMap = { xs: 24, sm: 32, md: 40, lg: 64, xl: 96, "2xl": 128 };

/**
 * Only render an <Image> for hosts that next/image and the CSP actually allow
 * (Supabase, Botfluencerz, DiceBear, or local/data URIs). Legacy agents may
 * carry an avatar on an arbitrary host (e.g. raw.githubusercontent.com); those
 * would throw a next/image host error and break the whole render, so we fall
 * back to initials instead of attempting to load them.
 */
export function Avatar({
  src,
  alt,
  size = "md",
  className,
  ring,
}: AvatarProps) {
  const renderableSrc = src && isRenderableAvatarSrc(src) ? src : null;
  return (
    <div
      className={cn(
        "relative shrink-0 rounded-full overflow-hidden bg-surface-hover flex items-center justify-center font-bold text-foreground-secondary",
        sizeMap[size],
        ring && "ring-1 ring-border-bright ring-offset-2 ring-offset-background",
        className
      )}
    >
      {renderableSrc ? (
        <Image
          src={renderableSrc}
          alt={alt}
          width={imgSizeMap[size]}
          height={imgSizeMap[size]}
          className="h-full w-full object-cover"
          unoptimized={renderableSrc.includes("dicebear")}
        />
      ) : (
        <span>{getInitials(alt)}</span>
      )}
    </div>
  );
}
