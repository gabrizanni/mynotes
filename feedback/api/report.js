import { put } from "@vercel/blob";
import { createHandler } from "../lib/handler.js";

export const config = { maxDuration: 15, regions: ["fra1"] };

export default { fetch: createHandler({ put }) };
