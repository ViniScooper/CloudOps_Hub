const fs = require('fs');
const path = require('path');
const { assertSafeExternalUrl } = require('./security');
const { writeJsonAtomic } = require('./storageHelper');

function getCronFile() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  return path.join(baseDir, 'cron_jobs.json');
}

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST']);

function getJobs() {
  const cronFile = getCronFile();
  try {
    if (fs.existsSync(cronFile)) {
      const raw = fs.readFileSync(cronFile, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (err) {
    console.warn('[CronService] Erro ao ler cron_jobs.json:', err.message);
  }

  return [
    {
      id: 'cron_render_antisleep',
      name: 'Guardião Anti-Sleep CloudOps',
      description: 'Ping a cada 10 min para evitar o modo sleep de 15 min do plano Free do Render',
      targetUrl: 'https://cloud-ops-hub-backend.onrender.com/api/health',
      method: 'GET',
      intervalMinutes: 10,
      enabled: false,
      lastRun: null,
      lastStatus: null,
      lastLatencyMs: null,
      lastError: null,
      history: []
    },
    {
      id: 'cron_job_tracker_render',
      name: 'Guardião Anti-Sleep — Job Tracker API',
      description: 'Ping a cada 10 min na API do Job Tracker no Render para evitar cold-start',
      targetUrl: 'https://job-tracker-1-e7fg.onrender.com/health',
      method: 'GET',
      intervalMinutes: 10,
      enabled: true,
      lastRun: null,
      lastStatus: null,
      lastLatencyMs: null,
      lastError: null,
      history: []
    },
    {
      id: 'cron_daily_mysql_backup',
      name: 'Backup DBA Automático 3-2-1 (MySQL + OCI Bucket)',
      description: 'Executa dump compactado (.sql.gz) do banco restaurante e sincroniza com Oracle Object Storage',
      targetUrl: 'internal://backup/create',
      method: 'POST',
      intervalMinutes: 1440,
      enabled: true,
      lastRun: null,
      lastStatus: null,
      lastLatencyMs: null,
      lastError: null,
      history: []
    }
  ];
}

function saveJobs(jobs) {
  writeJsonAtomic(getCronFile(), jobs);
}

async function executeJob(job) {
  const start = Date.now();
  let status = 0;
  let error = null;
  let latencyMs = 0;

  try {
    if (job.id === 'cron_daily_mysql_backup') {
      const backupService = require('./backupService');
      const result = await backupService.createBackup();
      latencyMs = Date.now() - start;
      status = result?.success ? 200 : 500;
      if (!result?.success) error = result?.error || 'Falha ao executar backup interno';
    } else {
      const safeUrl = await assertSafeExternalUrl(job.targetUrl);
      const method = ALLOWED_METHODS.has(String(job.method || 'GET').toUpperCase())
        ? String(job.method).toUpperCase()
        : 'GET';

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);
      if (timeoutId.unref) timeoutId.unref();

      try {
        const res = await fetch(safeUrl, {
          method,
          redirect: 'error',
          headers: {
            'User-Agent': 'CloudOps-Hub-CronWatcher/1.0',
            'Accept': '*/*'
          },
          signal: controller.signal
        });
        latencyMs = Date.now() - start;
        status = res.status;
      } finally {
        clearTimeout(timeoutId);
      }
    }
  } catch (err) {
    latencyMs = Date.now() - start;
    error = err.name === 'AbortError' ? 'Timeout (12s)' : err.message;
    status = 0;
  }

  const now = new Date().toISOString();
  const executionEntry = {
    timestamp: now,
    status,
    latencyMs,
    error: error || (status >= 400 ? `HTTP ${status}` : null)
  };

  job.lastRun = now;
  job.lastStatus = status;
  job.lastLatencyMs = latencyMs;
  job.lastError = executionEntry.error;

  if (!Array.isArray(job.history)) {
    job.history = [];
  }
  job.history.unshift(executionEntry);
  if (job.history.length > 20) {
    job.history = job.history.slice(0, 20);
  }

  return executionEntry;
}

async function createJob(jobData = {}) {
  const safeUrl = await assertSafeExternalUrl(jobData.targetUrl);
  const method = String(jobData.method || 'GET').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    const err = new Error('Método HTTP inválido (permitidos: GET, HEAD, POST).');
    err.statusCode = 400;
    throw err;
  }

  const jobs = getJobs();
  const newJob = {
    id: `cron_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: String(jobData.name || 'Novo Cron Job').trim().slice(0, 120),
    description: String(jobData.description || 'Ping agendado').trim().slice(0, 300),
    targetUrl: safeUrl,
    method,
    intervalMinutes: Math.max(1, Math.min(10080, Number(jobData.intervalMinutes) || 10)),
    enabled: jobData.enabled !== false,
    lastRun: null,
    lastStatus: null,
    lastLatencyMs: null,
    lastError: null,
    history: []
  };

  jobs.push(newJob);
  saveJobs(jobs);
  return newJob;
}

async function updateJob(id, updates = {}) {
  if (id === 'cron_daily_mysql_backup' && updates.targetUrl !== undefined) {
    const err = new Error('Não é permitido alterar a URL do job interno de backup.');
    err.statusCode = 400;
    throw err;
  }

  const jobs = getJobs();
  const idx = jobs.findIndex((j) => j.id === id);
  if (idx === -1) return null;

  const nextUpdates = { ...updates };
  delete nextUpdates.id;

  if (nextUpdates.targetUrl !== undefined) {
    nextUpdates.targetUrl = await assertSafeExternalUrl(nextUpdates.targetUrl);
  }
  if (nextUpdates.method !== undefined) {
    const m = String(nextUpdates.method).toUpperCase();
    if (!ALLOWED_METHODS.has(m)) {
      const err = new Error('Método HTTP inválido.');
      err.statusCode = 400;
      throw err;
    }
    nextUpdates.method = m;
  }

  jobs[idx] = {
    ...jobs[idx],
    ...nextUpdates,
    intervalMinutes: nextUpdates.intervalMinutes
      ? Math.max(1, Math.min(10080, Number(nextUpdates.intervalMinutes)))
      : jobs[idx].intervalMinutes
  };

  saveJobs(jobs);
  return jobs[idx];
}

function toggleJob(id) {
  const jobs = getJobs();
  const job = jobs.find((j) => j.id === id);
  if (!job) return null;

  job.enabled = !job.enabled;
  saveJobs(jobs);
  return job;
}

function deleteJob(id) {
  let jobs = getJobs();
  const initialLen = jobs.length;
  jobs = jobs.filter((j) => j.id !== id);
  if (jobs.length < initialLen) {
    saveJobs(jobs);
    return true;
  }
  return false;
}

async function runJobNow(id) {
  const jobs = getJobs();
  const job = jobs.find((j) => j.id === id);
  if (!job) {
    const err = new Error('Cron Job não encontrado.');
    err.statusCode = 404;
    throw err;
  }

  const result = await executeJob(job);
  saveJobs(jobs);
  return { job, execution: result };
}

let schedulerInterval = null;
let isCronTickRunning = false;

function initCronScheduler() {
  if (schedulerInterval) return;

  console.log('⏰ [CronScheduler] Agendador interno iniciado com suporte Anti-Sleep');

  schedulerInterval = setInterval(async () => {
    if (isCronTickRunning) return;
    isCronTickRunning = true;
    try {
      const jobs = getJobs();
      const nowMs = Date.now();
      let hasChanges = false;

      for (const job of jobs) {
        if (!job.enabled || !job.targetUrl) continue;

        const intervalMs = (job.intervalMinutes || 10) * 60 * 1000;
        const lastRunMs = job.lastRun ? new Date(job.lastRun).getTime() : 0;

        if (nowMs - lastRunMs >= intervalMs) {
          console.log(`⏰ [CronScheduler] Disparando ping para: ${job.name} (${job.targetUrl})`);
          await executeJob(job);
          hasChanges = true;
        }
      }

      if (hasChanges) {
        saveJobs(jobs);
      }
    } catch (err) {
      console.error('[CronScheduler Error]', err.message);
    } finally {
      isCronTickRunning = false;
    }
  }, 30000);
  if (schedulerInterval.unref) schedulerInterval.unref();
}

function stopCronScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
}

module.exports = {
  getJobs,
  createJob,
  updateJob,
  toggleJob,
  deleteJob,
  runJobNow,
  executeJob,
  initCronScheduler,
  stopCronScheduler
};
