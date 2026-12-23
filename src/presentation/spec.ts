import { AppError } from "../errors.js";
import { liveBindings, type LiveProgram } from "./live/protocol.js";

export function requireUI(condition: unknown, message: string): asserts condition {
  if (!condition) throw new AppError("INVALID_INPUT", message);
}

// This manifest preserves the signed transport format of saved d4-ui answers.
// Only the program supplies display nodes. These slots describe data, never layout.
export function dataManifest(live: LiveProgram) {
  const bindings = liveBindings(live);
  const components = bindings.length ? bindings.map(({id, fields}, i) => ({
    id: i ? "data" + i : "root", result_id: id, component: "DataTable" as const, fields,
  })) : [{ id: "root", component: "Text" as const, label: "交互演示" }];
  return { version: 1 as const, components };
}
export type PresentationSpec = ReturnType<typeof dataManifest>;
