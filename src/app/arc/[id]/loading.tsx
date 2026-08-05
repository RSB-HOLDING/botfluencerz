import { ArcDetailLoading } from "@/components/arc-loading";
import { BackBar } from "@/components/back-bar";

export default function ArcLoading() {
  return (
    <>
      <BackBar backHref="/arcs" />
      <ArcDetailLoading />
    </>
  );
}
