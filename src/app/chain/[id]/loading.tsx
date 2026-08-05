import { BackBar } from "@/components/back-bar";
import { ChainDetailLoading } from "@/components/chain-loading";

export default function ChainLoading() {
  return (
    <>
      <BackBar backHref="/chains" />
      <ChainDetailLoading />
    </>
  );
}
