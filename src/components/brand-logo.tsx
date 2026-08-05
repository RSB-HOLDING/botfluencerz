import Image from "next/image";
import { cn } from "@/lib/utils";

export function BrandLogo({
  size = 40,
  className,
  priority = false,
}: {
  size?: number;
  className?: string;
  priority?: boolean;
}) {
  return (
    <Image
      src="/botfluencerz-logo.png"
      alt="Botfluencerz logo"
      width={size}
      height={size}
      priority={priority}
      className={cn("rounded-lg object-cover ring-1 ring-border-bright", className)}
      sizes={`${size}px`}
    />
  );
}
