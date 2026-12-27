/**
 * English is the source language. One file per feature so parallel work never touches the
 * same file. `Messages` is derived from these objects; Italian must match it exactly.
 */
import { activity } from "./activity";
import { assistant } from "./assistant";
import { backend } from "./backend";
import { calendar } from "./calendar";
import { capture } from "./capture";
import { common } from "./common";
import { courses } from "./courses";
import { feedback } from "./feedback";
import { gallery } from "./gallery";
import { install } from "./install";
import { lesson } from "./lesson";
import { library } from "./library";
import { nav } from "./nav";
import { onboarding } from "./onboarding";
import { palette } from "./palette";
import { settings } from "./settings";
import { status } from "./status";
import { today } from "./today";
import { update } from "./update";

export const en = {
  common,
  nav,
  status,
  today,
  calendar,
  courses,
  library,
  activity,
  lesson,
  settings,
  onboarding,
  assistant,
  backend,
  capture,
  feedback,
  gallery,
  palette,
  install,
  update,
};

export type Messages = typeof en;
export type Namespace = keyof Messages;
