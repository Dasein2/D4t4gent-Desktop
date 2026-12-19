import type { AnalysisService } from "../../agent/service.js";
import { analysisOptions } from "../../analysis/options.js";
import { businessContextScope } from "../../business-context/store.js";
import { guardSql } from "../../db/guard.js";
import { DbSession } from "../../db/session.js";
import { withSourceAccess } from "../../db/source-operations.js";
import type { ConnectionConfig, ObjectDescription } from "../../db/types.js";
import { AppError, isAppError } from "../../errors.js";
import { changed, DESKTOP_OWNER, type Grant } from "./store.js";

export type ManagedAsset = ReturnType<McpAssets["resolve"]>;
export type Relation = { schema: string; name: string };
const systemScope =
  /^(?:information_schema|performance_schema|mysql|sys|pg_.*|dwa_.*|__internal_schema|_statistics_)$/i;
const canScope = (config: ConnectionConfig, name: string) =>
  !!name &&
  !systemScope.test(name) &&
  name.toLowerCase() !== config.workspace?.name.toLowerCase() &&
  (!config.analysisScopes || config.analysisScopes.includes(name));

export function permitsTable(grant: Grant, schema: string, name: string) {
  return (
    grant.mode !== "documents" &&
    grant.scopes.includes(schema) &&
    (grant.allTables === true || !!grant.tables?.some(t => t.schema === schema && t.name === name))
  );
}

export async function sharedTables(db: DbSession, grant: Grant) {
  if (!grant.tables?.length) return [];
  const { objects } = await db.catalogPage({
    relations: grant.tables,
    kinds: ["table", "view", "materialized_view", "foreign_table"],
    namesOnly: true,
    offset: 0,
    limit: 512,
    refresh: true,
  });
  // Recheck exact names after the driver's collation rules. Never return hidden
  // table counts or offsets from the underlying catalog.
  return objects
    .filter(t => permitsTable(grant, t.schema, t.name))
    .map(({ schema, name, kind }) => ({ schema, name, kind }));
}

export function validateQuery(grant: Grant, config: ConnectionConfig, sql: string) {
  if (!["query", "confirm"].includes(grant.mode)) throw new AppError("FORBIDDEN", "未授权查询。");
  const result = guardSql(sql, {
    engine: config.engine,
    savedQuery: true,
    restricted: true,
    allowedScopes: grant.scopes,
    external: { allows: (scope, name) => permitsTable(grant, scope, name) },
  });
  if (!result.ok || !result.parsed || result.kind !== "select")
    throw new AppError("SQL_SCOPE_VIOLATION", "仅允许对授权表执行可解析的单条 SELECT。");
}

export class McpAssets {
  constructor(private readonly service: AnalysisService) {}

  resolve(id: string) {
    const { profiles } = this.service;
    const view = profiles.getById(DESKTOP_OWNER, id);
    const config = profiles.connectionById(DESKTOP_OWNER, id);
    const fingerprint = profiles.connectionRevision(DESKTOP_OWNER, id);
    if (!view || !config || !fingerprint) throw new AppError("ASSET_ACCESS_REVOKED", "连接已不可用。");
    return {
      id,
      name: view.name,
      config,
      fingerprint,
      scope: businessContextScope(DESKTOP_OWNER, config),
    };
  }

  list() {
    return this.service.profiles.list(DESKTOP_OWNER).map(p => {
      const a = this.resolve(p.id);
      return {
        id: a.id,
        name: a.name,
        fingerprint: a.fingerprint,
        group: p.group,
        engine: a.config.engine,
        database: a.config.database,
        production: a.config.environment === "production",
        protectedScopes: a.config.productionScopes ?? [],
        masked: analysisOptions(this.service.config).masking.length > 0,
        documents: this.service.businessContext
          .list(a.scope)
          .map(({ id, name, revision, updatedAt }) => ({ id, name, revision, updatedAt })),
      };
    });
  }

  current(g: Grant) {
    const asset = this.resolve(g.profileId);
    if (asset.fingerprint !== g.fingerprint || !g.scopes.every(name => canScope(asset.config, name))) changed();
    if (["query", "confirm"].includes(g.mode) && analysisOptions(this.service.config).masking.length)
      throw new AppError("FORBIDDEN", "已启用按列名脱敏。请用数据库授权视图限制敏感列，当前仅允许结构和文档。");
    return asset;
  }

  document(g: Grant, id: string) {
    const allowed = g.documents.find(d => d.id === id);
    if (allowed) {
      try {
        const file = this.service.businessContext.get(this.current(g).scope, id);
        if (file.id === allowed.id && file.revision === allowed.revision) return file;
      } catch {
        /* A deleted or unreadable document is never listed. */
      }
    }
    throw new AppError("ASSET_ACCESS_REVOKED", "文档不可用。");
  }

  documents(g: Grant) {
    const scope = this.current(g).scope;
    return g.documents.flatMap(d => {
      try {
        const { id, name, updatedAt, revision } = this.service.businessContext.get(scope, d.id);
        if (id !== d.id || revision !== d.revision) return [];
        return [{ document_id: id, name, revision, updated_at: updatedAt }];
      } catch {
        return [];
      }
    });
  }

  async scopes(profileId: string, fingerprint: string) {
    const a = this.resolve(profileId);
    if (a.fingerprint !== fingerprint) changed();
    const result = await this.service
      .discoverScopes(
        {
          ...a.config,
          workspace: undefined,
          allowWeakReadOnly: false,
          connectTimeoutMs: Math.min(a.config.connectTimeoutMs ?? 10000, 10000),
        },
        true
      )
      .catch((error: unknown) => {
        if (isAppError(error) && error.code === "READONLY_UNVERIFIED")
          throw new AppError(
            "READONLY_UNVERIFIED",
            "无法证明该账号只读。请使用只有读取权限的数据库账号，重新保存连接后再试。"
          );
        throw new AppError("CONNECTION_FAILED", "无法读取范围，请在工作台检查连接、账号和跳板机指纹。");
      });
    if (this.resolve(profileId).fingerprint !== fingerprint) changed();
    return result.scopes.filter(s => canScope(a.config, s));
  }

  async verify(grants: Grant[], previous: Grant[]) {
    for (const g of grants) {
      const old = previous.find(p => p.profileId === g.profileId && p.fingerprint === g.fingerprint);
      const asset = this.current(g);
      if (g.mode === "documents") continue;
      const wider =
        !old ||
        g.scopes.some(s => !old.scopes.includes(s)) ||
        (old.mode === "structure" && g.mode !== "structure") ||
        (old.mode === "confirm" && g.mode === "query");
      if (g.tables && (wider || g.tables.some(t => !old || !permitsTable(old, t.schema, t.name)))) {
        const visible = await this.database(
          asset,
          g.scopes,
          15,
          () => this.current(g),
          db => sharedTables(db, g)
        );
        if (g.tables.some(t => !visible.some(v => v.schema === t.schema && v.name === t.name)))
          throw new AppError("ASSET_CHANGED", "部分表已不可见，请刷新并重新选择。");
      } else if (wider || (old?.tables && !g.tables)) {
        const available = await this.scopes(g.profileId, g.fingerprint);
        if (!g.scopes.every(s => available.includes(s))) changed();
      }
    }
    // Recheck every revision after asynchronous discovery, including unchanged grants.
    for (const g of grants) {
      this.current(g);
      for (const d of g.documents) this.document(g, d.id);
    }
  }

  async database<T>(
    asset: ManagedAsset,
    scopes: string[],
    seconds: number,
    assert: () => void,
    run: (db: DbSession) => Promise<T>
  ) {
    if (!scopes.length || !scopes.every(s => canScope(asset.config, s))) changed();
    const original = asset.config;
    const app = this.service.config;
    const config: ConnectionConfig = {
      ...original,
      analysisScopes: scopes,
      workspace: undefined,
      allowWeakReadOnly: false,
      productionScopes: original.productionScopes?.filter(s => scopes.includes(s)),
      connectTimeoutMs: Math.min(original.connectTimeoutMs ?? 10000, seconds * 1000, 10000),
    };
    const budgets = {
      ...app.budgets,
      maxResultBytes: Math.min(app.budgets.maxResultBytes, 192 * 1024),
      maxQueryTimeoutMs: Math.min(app.budgets.maxQueryTimeoutMs ?? 600000, seconds * 1000),
    };
    assert();
    return withSourceAccess(assert, async () => {
      const db = await DbSession.open({
        config,
        app: { ...app, budgets },
        results: this.service.results,
        isolatedRead: true,
      });
      try {
        assert();
        return await run(db);
      } finally {
        await db.close();
      }
    });
  }

  async browse(profileId: string, fingerprint: string, scopes: string[], search: string, offset: number) {
    const asset = this.resolve(profileId);
    const check = () => {
      if (this.resolve(profileId).fingerprint !== fingerprint) changed();
    };
    const page = await this.database(asset, scopes, 15, check, db =>
      db.catalogPage({
        kinds: ["table", "view", "materialized_view", "foreign_table"],
        namesOnly: true,
        search,
        limit: 60,
        offset,
        refresh: true,
      })
    );
    check();
    return { tables: page.objects.map(({ schema, name, kind }) => ({ schema, name, kind })), next: page.nextOffset };
  }
}

export function publicDescription(g: Grant, requested: Relation, info: ObjectDescription) {
  if (
    info.object.schema !== requested.schema ||
    info.object.name !== requested.name ||
    !permitsTable(g, info.object.schema, info.object.name)
  )
    changed();
  const keys = info.foreignKeys.filter(f => {
    const parts = f.references.split(".");
    return parts.length === 2 && permitsTable(g, parts[0]!, parts[1]!);
  });
  return {
    schema: requested.schema,
    name: requested.name,
    kind: info.object.kind,
    comment: info.object.comment?.slice(0, 1024),
    columns: info.columns.map(c => ({
      name: c.name,
      type: c.type,
      nullable: c.nullable,
      comment: c.comment?.slice(0, 512),
    })),
    primary_key: info.primaryKey,
    foreign_keys: keys,
    indexes: info.indexes.map(({ columns, unique }) => ({ columns, unique })),
  };
}
