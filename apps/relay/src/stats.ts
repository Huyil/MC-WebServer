import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface TrafficDelta {
  day: string;
  accountId: string;
  accountName: string;
  accountProvider: string;
  target: string;
  bytesIn: number;
  bytesOut: number;
  tcpBytesIn: number;
  tcpBytesOut: number;
  framesIn: number;
  framesOut: number;
  connections: number;
  onlineMs: number;
}

export interface ConnectionRecord {
  startedAt: number;
  endedAt: number;
  clientIp: string;
  target: string;
  upstreamProto: string;
  accountId: string;
  accountName: string;
  accountProvider: string;
  bytesIn: number;
  bytesOut: number;
  tcpBytesIn: number;
  tcpBytesOut: number;
  closeReason: string;
}

export interface ActiveConnectionView {
  connId: string;
  startedAt: number;
  durationSec: number;
  clientIp: string;
  target: string;
  upstreamProto: string;
  accountId: string;
  accountName: string;
  accountProvider: string;
  bytesIn: number;
  bytesOut: number;
  tcpBytesIn: number;
  tcpBytesOut: number;
  framesIn: number;
  framesOut: number;
}

export function formatDayKey(ts = Date.now()): string {
  // Use Asia/Shanghai (UTC+8) day boundary for operator-friendly daily stats
  const d = new Date(ts + 8 * 3600_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class RelayStatsStore {
  private db: DatabaseSync;
  private upsertDailyStmt: ReturnType<DatabaseSync['prepare']>;
  private insertConnLogStmt: ReturnType<DatabaseSync['prepare']>;
  private pruneConnLogStmt: ReturnType<DatabaseSync['prepare']>;
  private getCertPinStmt: ReturnType<DatabaseSync['prepare']>;
  private upsertCertPinStmt: ReturnType<DatabaseSync['prepare']>;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS traffic_daily (
        day TEXT NOT NULL,
        account_id TEXT NOT NULL,
        account_name TEXT NOT NULL DEFAULT '',
        account_provider TEXT NOT NULL DEFAULT '',
        target TEXT NOT NULL,
        bytes_in INTEGER NOT NULL DEFAULT 0,
        bytes_out INTEGER NOT NULL DEFAULT 0,
        tcp_bytes_in INTEGER NOT NULL DEFAULT 0,
        tcp_bytes_out INTEGER NOT NULL DEFAULT 0,
        frames_in INTEGER NOT NULL DEFAULT 0,
        frames_out INTEGER NOT NULL DEFAULT 0,
        connections INTEGER NOT NULL DEFAULT 0,
        online_ms INTEGER NOT NULL DEFAULT 0,
        last_seen_at INTEGER NOT NULL,
        PRIMARY KEY (day, account_id, target)
      );

      CREATE INDEX IF NOT EXISTS idx_traffic_daily_day ON traffic_daily(day);
      CREATE INDEX IF NOT EXISTS idx_traffic_daily_account ON traffic_daily(account_id);

      CREATE TABLE IF NOT EXISTS cert_pins (
        target TEXT PRIMARY KEY,
        fingerprint256 TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        seen_count INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS connection_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        client_ip TEXT NOT NULL,
        target TEXT NOT NULL,
        upstream_proto TEXT NOT NULL,
        account_id TEXT NOT NULL,
        account_name TEXT NOT NULL DEFAULT '',
        account_provider TEXT NOT NULL DEFAULT '',
        bytes_in INTEGER NOT NULL DEFAULT 0,
        bytes_out INTEGER NOT NULL DEFAULT 0,
        tcp_bytes_in INTEGER NOT NULL DEFAULT 0,
        tcp_bytes_out INTEGER NOT NULL DEFAULT 0,
        close_reason TEXT NOT NULL DEFAULT ''
      );

      CREATE INDEX IF NOT EXISTS idx_conn_log_ended ON connection_log(ended_at DESC);
    `);

    this.upsertDailyStmt = this.db.prepare(`
      INSERT INTO traffic_daily (
        day, account_id, account_name, account_provider, target,
        bytes_in, bytes_out, tcp_bytes_in, tcp_bytes_out,
        frames_in, frames_out, connections, online_ms, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day, account_id, target) DO UPDATE SET
        account_name = CASE WHEN excluded.account_name != '' THEN excluded.account_name ELSE traffic_daily.account_name END,
        account_provider = CASE WHEN excluded.account_provider != '' THEN excluded.account_provider ELSE traffic_daily.account_provider END,
        bytes_in = traffic_daily.bytes_in + excluded.bytes_in,
        bytes_out = traffic_daily.bytes_out + excluded.bytes_out,
        tcp_bytes_in = traffic_daily.tcp_bytes_in + excluded.tcp_bytes_in,
        tcp_bytes_out = traffic_daily.tcp_bytes_out + excluded.tcp_bytes_out,
        frames_in = traffic_daily.frames_in + excluded.frames_in,
        frames_out = traffic_daily.frames_out + excluded.frames_out,
        connections = traffic_daily.connections + excluded.connections,
        online_ms = traffic_daily.online_ms + excluded.online_ms,
        last_seen_at = MAX(traffic_daily.last_seen_at, excluded.last_seen_at)
    `);

    this.insertConnLogStmt = this.db.prepare(`
      INSERT INTO connection_log (
        started_at, ended_at, client_ip, target, upstream_proto,
        account_id, account_name, account_provider,
        bytes_in, bytes_out, tcp_bytes_in, tcp_bytes_out, close_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.pruneConnLogStmt = this.db.prepare(`
      DELETE FROM connection_log WHERE id NOT IN (
        SELECT id FROM connection_log ORDER BY id DESC LIMIT 2000
      )
    `);

    this.getCertPinStmt = this.db.prepare(
      `SELECT target, fingerprint256, subject, first_seen_at, last_seen_at, seen_count FROM cert_pins WHERE target = ?`,
    );

    this.upsertCertPinStmt = this.db.prepare(`
      INSERT INTO cert_pins (target, fingerprint256, subject, first_seen_at, last_seen_at, seen_count)
      VALUES (?, ?, ?, ?, ?, 1)
      ON CONFLICT(target) DO UPDATE SET
        fingerprint256 = excluded.fingerprint256,
        subject = excluded.subject,
        last_seen_at = excluded.last_seen_at,
        seen_count = cert_pins.seen_count + 1
    `);
  }

  recordTraffic(delta: TrafficDelta): void {
    if (
      delta.bytesIn === 0 &&
      delta.bytesOut === 0 &&
      delta.tcpBytesIn === 0 &&
      delta.tcpBytesOut === 0 &&
      delta.framesIn === 0 &&
      delta.framesOut === 0 &&
      delta.connections === 0 &&
      delta.onlineMs === 0
    ) {
      return;
    }
    this.upsertDailyStmt.run(
      delta.day,
      delta.accountId,
      delta.accountName,
      delta.accountProvider,
      delta.target,
      delta.bytesIn,
      delta.bytesOut,
      delta.tcpBytesIn,
      delta.tcpBytesOut,
      delta.framesIn,
      delta.framesOut,
      delta.connections,
      delta.onlineMs,
      Date.now(),
    );
  }

  recordConnection(rec: ConnectionRecord): void {
    this.insertConnLogStmt.run(
      rec.startedAt,
      rec.endedAt,
      rec.clientIp,
      rec.target,
      rec.upstreamProto,
      rec.accountId,
      rec.accountName,
      rec.accountProvider,
      rec.bytesIn,
      rec.bytesOut,
      rec.tcpBytesIn,
      rec.tcpBytesOut,
      rec.closeReason,
    );
    this.pruneConnLogStmt.run();
  }

  checkAndPinCert(
    target: string,
    fingerprint256: string,
    subject: string,
    strictTofu: boolean,
  ): { ok: boolean; status: 'pinned' | 'matched' | 'rotated' | 'mismatch'; previousFingerprint?: string } {
    const now = Date.now();
    const existing = this.getCertPinStmt.get(target) as
      | { target: string; fingerprint256: string; subject: string; first_seen_at: number; last_seen_at: number; seen_count: number }
      | undefined;
    if (!existing) {
      this.upsertCertPinStmt.run(target, fingerprint256, subject, now, now);
      return { ok: true, status: 'pinned' };
    }
    if (existing.fingerprint256 === fingerprint256) {
      this.upsertCertPinStmt.run(target, fingerprint256, subject, existing.first_seen_at, now);
      return { ok: true, status: 'matched' };
    }
    if (strictTofu) {
      return { ok: false, status: 'mismatch', previousFingerprint: existing.fingerprint256 };
    }
    this.upsertCertPinStmt.run(target, fingerprint256, subject, existing.first_seen_at, now);
    return { ok: true, status: 'rotated', previousFingerprint: existing.fingerprint256 };
  }

  querySummary(opts: { day?: string; days?: number; accountId?: string; target?: string }): Record<string, unknown> {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (opts.day) {
      where.push('day = ?');
      params.push(opts.day);
    } else if (opts.days && opts.days > 0) {
      const startDay = formatDayKey(Date.now() - (opts.days - 1) * 86_400_000);
      where.push('day >= ?');
      params.push(startDay);
    }
    if (opts.accountId) {
      where.push('account_id = ?');
      params.push(opts.accountId);
    }
    if (opts.target) {
      where.push('target = ?');
      params.push(opts.target);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const totals = this.db
      .prepare(
        `SELECT
          COALESCE(SUM(bytes_in), 0) AS bytesIn,
          COALESCE(SUM(bytes_out), 0) AS bytesOut,
          COALESCE(SUM(tcp_bytes_in), 0) AS tcpBytesIn,
          COALESCE(SUM(tcp_bytes_out), 0) AS tcpBytesOut,
          COALESCE(SUM(frames_in), 0) AS framesIn,
          COALESCE(SUM(frames_out), 0) AS framesOut,
          COALESCE(SUM(connections), 0) AS connections,
          COALESCE(SUM(online_ms), 0) AS onlineMs,
          COUNT(DISTINCT account_id) AS uniqueAccounts,
          COUNT(DISTINCT target) AS uniqueTargets
        FROM traffic_daily ${whereSql}`,
      )
      .get(...params);

    const byAccount = this.db
      .prepare(
        `SELECT
          account_id AS accountId,
          MAX(account_name) AS accountName,
          MAX(account_provider) AS accountProvider,
          SUM(bytes_in) AS bytesIn,
          SUM(bytes_out) AS bytesOut,
          SUM(tcp_bytes_in) AS tcpBytesIn,
          SUM(tcp_bytes_out) AS tcpBytesOut,
          SUM(frames_in) AS framesIn,
          SUM(frames_out) AS framesOut,
          SUM(connections) AS connections,
          SUM(online_ms) AS onlineMs,
          MAX(last_seen_at) AS lastSeenAt
        FROM traffic_daily ${whereSql}
        GROUP BY account_id
        ORDER BY (SUM(tcp_bytes_in) + SUM(tcp_bytes_out)) DESC, (SUM(bytes_in) + SUM(bytes_out)) DESC
        LIMIT 200`,
      )
      .all(...params);

    const byTarget = this.db
      .prepare(
        `SELECT
          target,
          COUNT(DISTINCT account_id) AS uniqueAccounts,
          SUM(bytes_in) AS bytesIn,
          SUM(bytes_out) AS bytesOut,
          SUM(tcp_bytes_in) AS tcpBytesIn,
          SUM(tcp_bytes_out) AS tcpBytesOut,
          SUM(connections) AS connections,
          SUM(online_ms) AS onlineMs,
          MAX(last_seen_at) AS lastSeenAt
        FROM traffic_daily ${whereSql}
        GROUP BY target
        ORDER BY (SUM(tcp_bytes_in) + SUM(tcp_bytes_out)) DESC
        LIMIT 100`,
      )
      .all(...params);

    const byDay = this.db
      .prepare(
        `SELECT
          day,
          COUNT(DISTINCT account_id) AS uniqueAccounts,
          SUM(bytes_in) AS bytesIn,
          SUM(bytes_out) AS bytesOut,
          SUM(tcp_bytes_in) AS tcpBytesIn,
          SUM(tcp_bytes_out) AS tcpBytesOut,
          SUM(connections) AS connections
        FROM traffic_daily ${whereSql}
        GROUP BY day
        ORDER BY day DESC
        LIMIT 60`,
      )
      .all(...params);

    const recentConnections = this.db
      .prepare(
        `SELECT
          id, started_at AS startedAt, ended_at AS endedAt, client_ip AS clientIp,
          target, upstream_proto AS upstreamProto, account_id AS accountId,
          account_name AS accountName, account_provider AS accountProvider,
          bytes_in AS bytesIn, bytes_out AS bytesOut,
          tcp_bytes_in AS tcpBytesIn, tcp_bytes_out AS tcpBytesOut,
          close_reason AS closeReason
        FROM connection_log
        ORDER BY id DESC
        LIMIT 100`,
      )
      .all();

    const pinnedCerts = this.db
      .prepare(
        `SELECT target, fingerprint256, subject, first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt, seen_count AS seenCount
         FROM cert_pins ORDER BY last_seen_at DESC LIMIT 100`,
      )
      .all();

    return {
      totals,
      byAccount,
      byTarget,
      byDay,
      recentConnections,
      pinnedCerts,
    };
  }

  close(): void {
    this.db.close();
  }
}
