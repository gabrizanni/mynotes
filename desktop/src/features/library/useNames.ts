import { useEffect, useState } from "react";

import type { NameRead } from "../../rpc";
import { useActions } from "../../state";

export type NamesRead = ReadonlyMap<string, NameRead>;
export const NO_NAMES: NamesRead = new Map();

/** The course and the lesson that these file names say; asked again when there is another course. Empty until the engine answers. */
export function useNames(names: readonly string[], courses: ReadonlyArray<{ readonly code: string }>): NamesRead {
  const actions = useActions();
  const [read, setRead] = useState(NO_NAMES);
  const asked = JSON.stringify([[...new Set(names)], courses.map((course) => course.code)]);
  useEffect(() => {
    let current = true;
    void actions.library.readNames((JSON.parse(asked) as [string[], string[]])[0]).then((answer) => {
      if (current) setRead(answer);
    });
    return () => {
      current = false;
    };
  }, [actions, asked]);
  return read;
}
