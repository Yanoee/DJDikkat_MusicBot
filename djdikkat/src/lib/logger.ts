/************************************************************
 * DJ DIKKAT - Music Bot
 * Logger
 * Timestamped console output — patches global console
 * Writes to stdout and a zip-archived, per-run rotating log file
 * Author: Yanoee
 ************************************************************/
import { inspect } from 'node:util';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import type { Client } from 'discord.js';
import { config } from '../config.ts';
import { currentRequestId } from './trace.ts';

// Only apply ANSI colors when attached to a real terminal.
const TTY = Boolean(process.stdout.isTTY);
const C = TTY
  ? { reset: '\x1b[0m', gray: '\x1b[90m', red: '\x1b[31m', yellow: '\x1b[33m', magenta: '\x1b[35m' }
  : { reset: '', gray: '', red: '', yellow: '', magenta: '' };

const _log   = console.log.bind(console);
const _warn  = console.warn.bind(console);
const _error = console.error.bind(console);
const _debug = console.debug.bind(console);

// ── Log level ─────────────────────────────────────────────────
// quiet   = errors/warnings only
// normal  = + routine info logs (default)
// verbose = + console.debug() diagnostics from specific subsystems
const LOG_LEVELS = ['quiet', 'normal', 'verbose'] as const;
type LogLevel = typeof LOG_LEVELS[number];
let LOG_LEVEL: LogLevel = 'normal';

export function getLogLevel(): LogLevel { return LOG_LEVEL; }
export function setLogLevel(level: unknown): LogLevel {
  if (LOG_LEVELS.includes(level as LogLevel)) LOG_LEVEL = level as LogLevel;
  return LOG_LEVEL;
}

// ── File output ───────────────────────────────────────────────
const LOG_FILE = config.paths.logFile;
const LOG_MAX  = 20 * 1024 * 1024; // 20 MB before rotation
const ANSI_RE  = /\x1b\[[0-9;]*m/g;
let _logStream: fs.WriteStream | null = null;
let _writeCount = 0;

function writeFile(line: string): void {
  if (!_logStream) {
    try {
      fs.mkdirSync(dirname(LOG_FILE), { recursive: true });
      _logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
      _logStream.on('error', () => { _logStream = null; });
    } catch { return; }
  }
  _logStream.write(line.replace(ANSI_RE, '') + '\n');
  if (++_writeCount % 100 === 0) {
    try {
      if (fs.statSync(LOG_FILE).size > LOG_MAX) rotate();
    } catch {}
  }
}

/**
 * Moves the full bot.log aside while it is still open: the old stream keeps writing into the
 * renamed file, so lines it still holds aren't lost, and it is zipped only once that stream
 * has closed. The next line opens a fresh bot.log.
 */
function rotate(): void {
  const old = _logStream;
  _logStream = null;
  const archived = moveToArchive();
  if (!old) { if (archived) zipArchived(archived); return; }
  old.once('close', () => { if (archived) zipArchived(archived); });
  old.end();
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Timestamp, plus the request id when the line belongs to an interaction or API call. */
function ts(): string {
  const d = new Date();
  const rid = currentRequestId();
  return `${C.gray}[${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}]${rid ? ` [rid:${rid}]` : ''}${C.reset}`;
}

function fmt(...args: unknown[]): string {
  return args.map(a => {
    if (a instanceof Error) return a.stack || a.message;
    if (typeof a === 'string') return a;
    return inspect(a, { depth: 3, colors: TTY });
  }).join(' ');
}

// Patch console — each call writes to stdout AND the log file.
// warn/error always fire; log/debug are level-gated.
console.log = (...a: unknown[]) => {
  if (LOG_LEVEL === 'quiet') return;
  const l = `${ts()} ${fmt(...a)}`; _log(l); writeFile(l);
};
console.warn  = (...a: unknown[]) => { const l = `${ts()} ${C.yellow}${fmt(...a)}${C.reset}`; _warn(l);  writeFile(l); };
console.error = (...a: unknown[]) => { const l = `${ts()} ${C.red}${fmt(...a)}${C.reset}`;    _error(l); writeFile(l); };
console.debug = (...a: unknown[]) => {
  if (LOG_LEVEL !== 'verbose') return;
  const l = `${ts()} ${C.magenta}🔍 ${fmt(...a)}${C.reset}`; _debug(l); writeFile(l);
};

// ── Archive previous run on startup ─────────────────────────────
// Runs once at module load (before anything writes a log line) so every
// process start gets a clean bot.log, while the previous run is kept as its
// own zipped file — whatever triggered the restart (panel, crash, systemctl).
const ARCHIVE_DIR  = join(dirname(LOG_FILE), 'archive');
const ARCHIVE_KEEP = 30;

function stamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

function pruneArchive(): void {
  try {
    const files = fs.readdirSync(ARCHIVE_DIR)
      .filter(f => f.startsWith('bot-') && (f.endsWith('.log') || f.endsWith('.log.zip')))
      .map(f => ({ f, t: fs.statSync(join(ARCHIVE_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(ARCHIVE_KEEP)) fs.unlinkSync(join(ARCHIVE_DIR, f));
  } catch {}
}

// The single way a log file ever leaves: renamed into logs/ and zipped.
// The rename is instant; the zip runs in the background (never blocking the
// bot). `zip -jm` deletes the source only on success, so a missing zip binary
// leaves the plain .log archived instead of losing it.
function moveToArchive(): string | null {
  try {
    if (!fs.existsSync(LOG_FILE) || fs.statSync(LOG_FILE).size === 0) return null;
    fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
    let archived = join(ARCHIVE_DIR, `bot-${stamp()}.log`);
    for (let n = 2; fs.existsSync(archived) || fs.existsSync(`${archived}.zip`); n++) archived = join(ARCHIVE_DIR, `bot-${stamp()}-${n}.log`);
    fs.renameSync(LOG_FILE, archived);
    return archived;
  } catch {
    return null;
  }
}

function zipArchived(archived: string): void {
  execFile('zip', ['-jmq', `${archived}.zip`, archived], () => pruneArchive());
}

// Once at module load, before anything writes a line.
const previousRun = moveToArchive();
if (previousRun) zipArchived(previousRun);

/**
 * Truncates bot.log in place (safe with the append-mode stream open —
 * writes seek to EOF), so the stream never has to be reopened.
 */
export function clearLogFile(): boolean {
  try {
    if (fs.existsSync(LOG_FILE)) fs.truncateSync(LOG_FILE, 0);
    _writeCount = 0;
    return true;
  } catch (err) {
    _error(`Failed to clear log file: ${(err as Error).message}`);
    return false;
  }
}

// ── Heartbeat ─────────────────────────────────────────────────
export function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds / 3600) % 24);
  const m = Math.floor((seconds / 60) % 60);
  const s = Math.floor(seconds % 60);
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`, `${s}s`].filter(Boolean).join(' ');
}

export function startHeartbeat(client: Client, getActiveVoiceCount: () => number): void {
  const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
  setInterval(() => {
    const m = process.memoryUsage();
    const memory = `${mb(m.rss)}MB (heap ${mb(m.heapUsed)}/${mb(m.heapTotal)} MB, ext ${mb(m.external)} MB)`;
    const line = `${ts()} 💓 ${getActiveVoiceCount()} playing  •  ${client.guilds.cache.size} guilds  •  ${memory}  •  up ${formatUptime(process.uptime())}`;
    _log(line);
    writeFile(line);
  }, 10 * 60 * 1000);
}
