import { useEffect, useRef } from "react";

import { Banner } from "../components";

/** What `usePlacedError` keeps, where the student did it. Someone who saved while leaving is at the top of a long form: it comes into view. */
export function PlacedError({ children }: { children: string | null }) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (children) place.current?.scrollIntoView?.({ block: "nearest" });
  }, [children]);
  return children ? (
    <div ref={place}>
      <Banner tone="danger">{children}</Banner>
    </div>
  ) : null;
}
