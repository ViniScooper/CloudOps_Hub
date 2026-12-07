/**
 * auditService.js — Trilha de Auditoria e Registro de Ações Críticas (Audit Trail)
 */

const fs = require('fs');
const path = require('path');

function getLogFile() {
  if (process.env.CLOUDOPS_AUDIT_LOG) {
    return process.env.CLOUDOPS_AUDIT_LOG;
  }
  if (process.env.CLOUDOPS_DATA_DIR) {
    return path.join(process.env.CLOUDOPS_DATA_DIR, 'audit_trail.log');
  }
  return path.join(__dirname, '..', 'audit_trail.log');
}

const MAX_MEMORY_EVENTS = 200;
const memoryEvents = [];

function logEvent({ user = 'system', action, target = '-', ip = '127.0.0.1', status = 'SUCCESS', details = '' }) {
  const entry = {
    id: 'evt_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
    timestamp: new Date().toISOString(),
    user,
    action,
    target,
    ip,
    status,
    details: typeof details === 'string' ? details.slice(0, 500) : JSON.stringify(details).slice(0, 500)
  };

  memoryEvents.unshift(entry);
  if (memoryEvents.length > MAX_MEMORY_EVENTS) {
    memoryEvents.pop();
  }

  try {
    const logFile = getLogFile();
    const dir = path.dirname(logFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.appendFile(logFile, JSON.stringify(entry) + '\n', (err) => {
      if (err) console.error('[AuditService] Erro ao gravar log em disco:', err.message);
    });
  } catch (err) {
    console.error('[AuditService] Falha ao persistir evento:', err.message);
  }

  return entry;
}

function getRecentEvents(limit = 100) {
  const parsed = Number.parseInt(limit, 10);
  const safeLimit = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), MAX_MEMORY_EVENTS) : 100;
  return memoryEvents.slice(0, safeLimit);
}

function clearEvents() {
  memoryEvents.length = 0;
}

module.exports = {
  logEvent,
  getRecentEvents,
  clearEvents
};
