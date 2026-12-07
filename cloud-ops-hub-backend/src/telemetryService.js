/**
 * CLOUDOPS HUB — TELEMETRY & SYSTEM MONITORING SERVICE
 */

const fs = require('fs');
const path = require('path');
const { maskSensitiveData } = require('./security');
const { writeJsonAtomic } = require('./storageHelper');

const MAX_LOGS = 500;
let inMemoryLogs = [];
let loadedForFile = null;

function getLogsFile() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  return path.join(baseDir, 'telemetry_logs.json');
}

function loadLogs() {
  const logsFile = getLogsFile();
  if (loadedForFile === logsFile) return;
  loadedForFile = logsFile;
  try {
    if (fs.existsSync(logsFile)) {
      const raw = fs.readFileSync(logsFile, 'utf8');
      const parsed = JSON.parse(raw);
      inMemoryLogs = Array.isArray(parsed) ? parsed : [];
    } else {
      inMemoryLogs = [];
    }
  } catch (err) {
    console.error('Erro ao ler telemetry_logs.json:', err.message);
    inMemoryLogs = [];
  }
}

function saveLogs() {
  try {
    writeJsonAtomic(getLogsFile(), inMemoryLogs.slice(0, MAX_LOGS));
  } catch (err) {
    console.error('Erro ao salvar telemetry_logs.json:', err.message);
  }
}

function recordLog({
  level = 'INFO',
  source = 'Sistema',
  message = '',
  path: reqPath = '',
  method = 'GET',
  statusCode = 200,
  details = null,
  ip = '127.0.0.1',
  userAgent = ''
}) {
  loadLogs();
  const rawDetails = details ? (typeof details === 'object' ? JSON.stringify(details, null, 2) : String(details)) : null;
  const newLog = {
    id: `log-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    timestamp: new Date().toLocaleString('pt-BR'),
    level: String(level).toUpperCase(),
    source,
    message: maskSensitiveData(String(message)),
    path: reqPath,
    method: String(method).toUpperCase(),
    statusCode: Number(statusCode) || 200,
    details: rawDetails ? maskSensitiveData(rawDetails) : null,
    ip: String(ip || '127.0.0.1').replace('::ffff:', ''),
    userAgent
  };

  inMemoryLogs.unshift(newLog);
  if (inMemoryLogs.length > MAX_LOGS) inMemoryLogs.pop();
  saveLogs();

  return newLog;
}

function getLogs({ level, source, search, limit = 100 } = {}) {
  loadLogs();
  let filtered = [...inMemoryLogs];

  if (level && level !== 'ALL') {
    filtered = filtered.filter((l) => l.level === String(level).toUpperCase());
  }

  if (source && source !== 'ALL') {
    filtered = filtered.filter((l) => l.source.toLowerCase().includes(String(source).toLowerCase()));
  }

  if (search && String(search).trim()) {
    const q = String(search).toLowerCase().trim();
    filtered = filtered.filter((l) =>
      l.message.toLowerCase().includes(q) ||
      (l.path && l.path.toLowerCase().includes(q)) ||
      (l.details && l.details.toLowerCase().includes(q)) ||
      l.source.toLowerCase().includes(q)
    );
  }

  const parsedLimit = Number.parseInt(limit, 10);
  const safeLimit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 500) : 100;

  const metrics = {
    total: inMemoryLogs.length,
    errors: inMemoryLogs.filter((l) => l.level === 'ERROR' || l.statusCode >= 500).length,
    warnings: inMemoryLogs.filter((l) => l.level === 'WARN' || (l.statusCode >= 400 && l.statusCode < 500)).length,
    info: inMemoryLogs.filter((l) => l.level === 'INFO' && l.statusCode < 400).length,
    recentCount: filtered.length
  };

  return {
    logs: filtered.slice(0, safeLimit),
    metrics
  };
}

function clearLogs() {
  loadLogs();
  inMemoryLogs = [];
  saveLogs();
  return { success: true, message: 'Todos os logs de telemetria foram limpos.' };
}

module.exports = {
  recordLog,
  getLogs,
  clearLogs
};
