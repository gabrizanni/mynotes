import { readFileSync } from "node:fs";

/** Everything a report may contain. src/mynotes/resources/feedback-schema.json is the same file, for the engine. */
export const schema = JSON.parse(readFileSync(new URL("./schema.json", import.meta.url), "utf8"));

/** The part of JSON Schema that the file uses; `fits` in src/mynotes/feedback.py reads it in the same way. */
export function fits(value, rule) {
  if (rule.enum) return rule.enum.includes(value);
  const kinds = [rule.type].flat();
  if (value === null) return kinds.includes("null");
  if (typeof value === "string") {
    const length = [...value].length;
    return kinds.includes("string") && value.isWellFormed() && length >= (rule.minLength ?? 0) && length <= rule.maxLength
      && (!rule.pattern || new RegExp(rule.pattern).test(value));
  }
  if (Array.isArray(value)) return kinds.includes("array") && value.length <= rule.maxItems && value.every((item) => fits(item, rule.items));
  if (typeof value !== "object" || !kinds.includes("object")) return false;
  const names = Object.keys(value);
  return names.length === rule.required.length && names.every((name) => Object.hasOwn(rule.properties, name) && fits(value[name], rule.properties[name]));
}
