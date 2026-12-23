import { z } from "zod";
import type { LiveState } from "./live/protocol.js";

export const InteractionRequest = z.strictObject({
  surface_id: z.string().regex(/^ui_task_[a-z0-9]{20}$/),
  revision: z.int().min(1).max(1_000_000),
  idempotency_key: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  action: z.literal("state"),
  values: z.record(z.string().max(40), z.union([z.number(), z.boolean(), z.string().max(120)])),
});
export type InteractionRequest = z.infer<typeof InteractionRequest>;
export interface PresentationView { inputs?: LiveState }
