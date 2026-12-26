import { useMemo } from "react";

import { useAppState } from "../../state";
import { audioExtensions } from "./model";

/** Audio types the engine imports, from the student's configuration. */
export function useAudioExtensions(): readonly string[] {
  const config = useAppState((state) => state.config.config);
  return useMemo(() => audioExtensions(config), [config]);
}
