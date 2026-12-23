import { CreateSurfaceMessageSchema, UpdateDataModelMessageSchema, type UpdateDataModelMessage } from "@a2ui/web_core/v1_0";
import type { Binding } from "./bindings.js";
import type { PresentationSpec } from "./spec.js";
import type { LiveProgram } from "./live/protocol.js";

// Only structural IDs, trusted component names and server-issued slots enter the binder.
// All untrusted labels and cell values remain inert data, never A2UI expressions.
export class A2UIAdapter {
  programPatch(surfaceId: string, live: LiveProgram): UpdateDataModelMessage[] {
    return [UpdateDataModelMessageSchema.parse({
      version: "1.0", updateDataModel: { surfaceId, path: "/live", value: live },
    })];
  }

  compile(surfaceId: string, spec: PresentationSpec, tables: Binding[], live: LiveProgram) {
    const components = spec.components.map((node, slot) => ({
      id: node.id, component: node.component, slot,
    }));
    return CreateSurfaceMessageSchema.parse({
      version: "1.0",
      createSurface: {
        surfaceId, catalogId: "d4t4gent:analysis-v1", components,
        dataModel: { nodes: spec.components, tables, artifacts: [], live },
      },
    });
  }
}
