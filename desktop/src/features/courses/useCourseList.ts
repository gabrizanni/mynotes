import { useMemo } from "react";

import { useAppState } from "../../state";
import { courseList } from "./model";

/** The courses, by name, for menus and labels. The recorder learns of a new one later than the configuration does. */
export function useCourseList(): ReadonlyArray<{ code: string; name: string }> {
  const config = useAppState((state) => state.config.config);
  const dashboard = useAppState((state) => state.capture.dashboard);
  return useMemo(() => courseList({ config, dashboard }), [config, dashboard]);
}
