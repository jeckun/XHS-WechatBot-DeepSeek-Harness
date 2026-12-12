// SQLite 队列：状态机 + 去重 + 重试计数
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { titleFromText } from "./links.mjs";

export const STATUS = {
  PENDING: "pending",
  PROCESSING: "processing",
  DONE: "done",
  RETRY: "retry",
  DEFERRED: "deferred",     // 配额类，次日再试，不计重试次数
  NEEDS_LOGIN: "needs_login",
  FAILED: "failed",
  IGNORED: "ignored",       // 消息里没有可识别的小红书链接
};

export const ERROR_KIND = {
  UI: "ui",
  QUOTA: "quota",
  LOGIN: "login",
  PERMANENT: "permanent",
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id     TEXT UNIQUE,
  url         TEXT NOT NULL,
  title       TEXT,
  status      TEXT NOT NULL DEFAULT 'pending',
  kind        TEXT NOT NULL DEFAULT 'xhs',
  attempts    INTEGER NOT NULL DEFAULT 0,
  error_kind  TEXT,
  error_msg   TEXT,
  raw_text    TEXT,
  output_path TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_status ON tasks(status, id);
CREATE TABLE IF NOT EXISTS handoff (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  raw_text   TEXT NOT NULL,
  from_user  TEXT,
  status     TEXT NOT NULL DEFAULT 'new',   -- new | handled
  created_at TEXT NOT NULL,
  handled_at TEXT
);
`;

function kindFilter(kinds) {
  if (!Array.isArray(kinds) || !kinds.length) return { sql: "", args: [] };
  return { sql: `AND kind IN (${kinds.map(() => "?").join(",")})`, args: kinds };
}

export function openQueue(dbPath) {
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  // 迁移：记录解析后的真实 noteId（短链解出的），用于跨 URL 形式去重
  try { db.exec("ALTER TABLE tasks ADD COLUMN resolved_note_id TEXT"); } catch {}
  // 迁移：这条是否曾被顺延过（重排回 pending 后仍能在队列里标出「顺延」）
  try { db.exec("ALTER TABLE tasks ADD COLUMN deferred_once INTEGER NOT NULL DEFAULT 0"); } catch {}
  // 迁移：任务类型（xhs=小红书文稿，ig=Ins 博主）
  try { db.exec("ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'xhs'"); } catch {}

  const now = () => new Date().toISOString();

  const api = {
    db,

    /** 入队。按 note_id 去重；返回 {id, duplicate} */
    enqueue({ noteId, url, rawText = "", kind = "xhs", title = null, refresh = false }) {
      const existing = noteId
        ? db.prepare("SELECT id, status, kind FROM tasks WHERE note_id = ?").get(noteId)
        : null;
      if (existing) {
        // 失败/顺延的条目：重发视为"再试一次"，重新置为待处理；
        // refresh=true（Ins 博主重新采集）时，已完成的也重新跑。
        if (
          refresh ||
          existing.status === STATUS.FAILED ||
          existing.status === STATUS.DEFERRED
        ) {
          db.prepare(
            "UPDATE tasks SET status=?, attempts=0, error_kind=NULL, error_msg=NULL, updated_at=? WHERE id=?",
          ).run(STATUS.PENDING, now(), existing.id);
          return { id: existing.id, duplicate: false, status: STATUS.PENDING, retried: true };
        }
        return { id: existing.id, duplicate: true, status: existing.status };
      }

      const r = db
        .prepare(
          "INSERT INTO tasks (note_id, url, title, kind, raw_text, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
        )
        .run(
          noteId || null,
          url,
          title ?? titleFromText(rawText),
          kind,
          rawText,
          STATUS.PENDING,
          now(),
          now(),
        );
      return { id: Number(r.lastInsertRowid), duplicate: false, status: STATUS.PENDING };
    },

    /** 解析出真实 noteId 后回填 */
    setResolved(id, noteId) {
      db.prepare("UPDATE tasks SET resolved_note_id = ?, updated_at = ? WHERE id = ?").run(noteId, now(), id);
    },

    /** 是否已经有同一 noteId 的完成记录（跨短链/完整链接去重） */
    doneByNoteId(noteId) {
      if (!noteId) return null;
      return db
        .prepare("SELECT * FROM tasks WHERE status='done' AND (resolved_note_id = ? OR note_id = ?) LIMIT 1")
        .get(noteId, noteId);
    },

    /** 入队时若该 noteId 已收录，直接判重 */
    existsAnyByNoteId(noteId) {
      if (!noteId) return null;
      return db
        .prepare("SELECT * FROM tasks WHERE resolved_note_id = ? OR note_id = ? LIMIT 1")
        .get(noteId, noteId);
    },
    get(id) {
      return db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
    },

    /** 消息里没有可识别的链接：记一笔但不阻塞队列 */
    enqueueIgnored({ rawText }) {
      const r = db
        .prepare(
          "INSERT INTO tasks (note_id, url, raw_text, status, created_at, updated_at) VALUES (?,?,?,?,?,?)",
        )
        .run(null, "", rawText, STATUS.IGNORED, now(), now());
      return Number(r.lastInsertRowid);
    },

    /** 最新一条待处理（新链接优先）；kinds 可限定任务类型（如外网不通时只跑 xhs） */
    nextNewest(kinds = null) {
      const { sql, args } = kindFilter(kinds);
      return db
        .prepare(
          `SELECT * FROM tasks WHERE status IN ('pending','retry','needs_login','deferred') ${sql} ORDER BY deferred_once ASC, id DESC LIMIT 1`,
        )
        .get(...args);
    },

    /** 最早一条待处理（先进先出清积压） */
    nextOldest(kinds = null) {
      const { sql, args } = kindFilter(kinds);
      return db
        .prepare(
          `SELECT * FROM tasks WHERE status IN ('pending','retry','needs_login','deferred') ${sql} ORDER BY deferred_once ASC, id ASC LIMIT 1`,
        )
        .get(...args);
    },

    /** 消息超出服务边界：不丢弃，转交助手处理 */
    enqueueHandoff({ rawText, from = "" }) {
      const r = db
        .prepare("INSERT INTO handoff (raw_text, from_user, created_at) VALUES (?,?,?)")
        .run(rawText, from, now());
      return Number(r.lastInsertRowid);
    },

    listHandoff(status = "new") {
      return db
        .prepare("SELECT * FROM handoff WHERE status = ? ORDER BY id ASC")
        .all(status);
    },

    markHandoff(id, status = "handled") {
      db.prepare("UPDATE handoff SET status=?, handled_at=? WHERE id=?").run(status, now(), id);
    },

    handoffCount(status = "new") {
      const r = db.prepare("SELECT COUNT(*) n FROM handoff WHERE status=?").get(status);
      return Number(r.n);
    },
    /** 跨天恢复：昨天因配额顺延的任务，今天重新入队 */
    requeueDeferredNotToday(todayStr) {
      const rows = db.prepare("SELECT id, updated_at FROM tasks WHERE status='deferred'").all();
      const localDate = (iso) => new Date(iso).toLocaleDateString("en-CA");
      const ids = rows.filter((r) => localDate(r.updated_at) !== todayStr).map((r) => r.id);
      if (!ids.length) return 0;
      const stmt = db.prepare("UPDATE tasks SET status='pending', attempts=0, updated_at=? WHERE id=?");
      for (const id of ids) stmt.run(now(), id);
      return ids.length;
    },

    /** 手动重排：把指定状态的任务放回 pending */
    requeueByStatus(status) {
      const r = db
        .prepare("UPDATE tasks SET status='pending', attempts=0, error_kind=NULL, error_msg=NULL, updated_at=? WHERE status=?")
        .run(now(), status);
      return Number(r.changes);
    },

    requeueById(id) {
      const r = db
        .prepare("UPDATE tasks SET status='pending', attempts=0, error_kind=NULL, error_msg=NULL, updated_at=? WHERE id=?")
        .run(now(), id);
      return Number(r.changes);
    },
    countByStatus() {
      const rows = db.prepare("SELECT status, COUNT(*) n FROM tasks GROUP BY status").all();
      return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
    },

    pendingCount() {
      const r = db
        .prepare(
          "SELECT COUNT(*) n FROM tasks WHERE status IN ('pending','retry','needs_login','deferred')",
        )
        .get();
      return Number(r.n);
    },

    /** 待处理的某类任务数（kind='ig' 用来决定是否要先做外网预检） */
    countPendingKind(kind) {
      const r = db
        .prepare(
          "SELECT COUNT(*) n FROM tasks WHERE status IN ('pending','retry','needs_login','deferred') AND kind = ?",
        )
        .get(kind);
      return Number(r.n);
    },

    setTitle(id, title) {
      db.prepare("UPDATE tasks SET title = ?, updated_at = ? WHERE id = ?").run(title, now(), id);
    },

    mark(id, status, extra = {}) {
      const cur = api.get(id);
      if (!cur) return;
      const deferredOnce = status === STATUS.DEFERRED ? 1 : cur.deferred_once || 0;
      const attempts =
        extra.attempts !== undefined
          ? extra.attempts
          : status === STATUS.RETRY
            ? cur.attempts + 1
            : cur.attempts;
      if (extra.clearError) {
        // 成功即洗净历史错误：否则重试成功后仍留 error_kind，统计会把成功算成失败
        db.prepare(
          `UPDATE tasks SET status=?, attempts=?, error_kind=NULL, error_msg=NULL,
           output_path=COALESCE(?,output_path), deferred_once=?, updated_at=? WHERE id=?`,
        ).run(status, attempts, extra.outputPath ?? null, deferredOnce, now(), id);
        return;
      }
      db.prepare(
        `UPDATE tasks SET status=?, attempts=?, error_kind=COALESCE(?,error_kind),
         error_msg=COALESCE(?,error_msg), output_path=COALESCE(?,output_path),
         deferred_once=?, updated_at=? WHERE id=?`,
      ).run(
        status,
        attempts,
        extra.errorKind ?? null,
        extra.errorMsg ?? null,
        extra.outputPath ?? null,
        deferredOnce,
        now(),
        id,
      );
    },

    /** 进程重启后把卡在 processing 的条目回滚为 pending */
    recoverStuck() {
      const r = db
        .prepare(
          "UPDATE tasks SET status='pending', updated_at=? WHERE status='processing'",
        )
        .run(now());
      return Number(r.changes);
    },

    close() {
      db.close();
    },
  };

  return api;
}


