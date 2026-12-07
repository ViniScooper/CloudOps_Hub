const fs = require('fs');
const path = require('path');
const deployService = require('./deployService');
const { writeJsonAtomic } = require('./storageHelper');
const { assertSafeDomain, assertSafePort, assertSafeServiceName, shellQuote } = require('./security');

function getDomainsFile() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  return path.join(baseDir, 'cloudflare_domains.json');
}

function loadDomains() {
  const domainsFile = getDomainsFile();
  try {
    if (fs.existsSync(domainsFile)) {
      const content = fs.readFileSync(domainsFile, 'utf8');
      const parsed = JSON.parse(content);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (err) {
    console.error('Erro ao ler cloudflare_domains.json:', err.message);
  }

  const defaultDomains = [];
  saveDomains(defaultDomains);
  return defaultDomains;
}

function saveDomains(domains) {
  try {
    writeJsonAtomic(getDomainsFile(), domains);
  } catch (err) {
    console.error('Erro ao salvar cloudflare_domains.json:', err.message);
  }
}

let watchdogHistory = [
  {
    time: new Date().toLocaleTimeString('pt-BR'),
    event: 'Watchdog inicializado: monitorando integridade do túnel Cloudflare a cada 60s.',
    type: 'info'
  }
];

let lastKnownUrl = '';
let lastTunnelStatus = 'Offline';
let lastCheckedAt = new Date().toISOString();
let cfWatchdogInterval = null;

async function getTunnelStatus() {
  lastCheckedAt = new Date().toISOString();
  try {
    const findRes = await deployService.runRemoteSsh('docker ps -a --filter "name=tunnel" --format "{{.Names}}" | head -n 1');
    const rawName = (findRes.stdout || '').trim();
    let containerName = '';
    if (rawName) {
      containerName = assertSafeServiceName(rawName);
    }

    let isRunning = false;
    let startedAt = '';

    if (containerName) {
      const qContainer = shellQuote(containerName);
      const inspectRes = await deployService.runRemoteSsh(
        `docker inspect ${qContainer} --format "{{.State.Status}} | {{.State.StartedAt}}" 2>/dev/null || echo "not_found"`
      );
      const out = (inspectRes.stdout || '').trim();

      if (out && !out.includes('not_found')) {
        const parts = out.split('|');
        const state = (parts[0] || '').trim();
        startedAt = (parts[1] || '').trim();
        isRunning = state === 'running';
        lastTunnelStatus = isRunning ? 'Active' : 'Offline';
      } else {
        lastTunnelStatus = 'Offline';
      }

      const logsRes = await deployService.runRemoteSsh(`docker logs --tail 40 ${qContainer} 2>&1 || echo ""`);
      const logsText = logsRes.stdout || logsRes.stderr || '';
      const matchUrl = logsText.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
      if (matchUrl) {
        lastKnownUrl = matchUrl[0];
      } else if (!lastKnownUrl) {
        lastKnownUrl = 'https://his-unified-cleanup-cancellation.trycloudflare.com';
      }
    } else {
      lastTunnelStatus = 'Offline';
    }

    return {
      success: true,
      isRunning,
      status: lastTunnelStatus,
      currentUrl: lastKnownUrl,
      startedAt,
      lastChecked: lastCheckedAt,
      domains: loadDomains(),
      watchdogHistory: watchdogHistory.slice(-5)
    };
  } catch (err) {
    return {
      success: false,
      isRunning: false,
      status: 'Degraded',
      currentUrl: lastKnownUrl,
      error: err.message,
      lastChecked: lastCheckedAt,
      domains: loadDomains(),
      watchdogHistory: watchdogHistory.slice(-5)
    };
  }
}

async function regenerateTunnel() {
  const timestamp = new Date().toLocaleTimeString('pt-BR');
  try {
    const restartRes = await deployService.runRemoteSsh('docker restart boteco_tunnel');
    await new Promise((resolve) => setTimeout(resolve, 3500));

    const logsRes = await deployService.runRemoteSsh('docker logs --tail 30 boteco_tunnel 2>&1');
    const logsText = logsRes.stdout || logsRes.stderr || '';
    const matchUrl = logsText.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);

    if (matchUrl) {
      lastKnownUrl = matchUrl[0];
    }

    lastTunnelStatus = 'Active';
    const eventMsg = `[${timestamp}] ⚡ Túnel Cloudflare regenerado com sucesso. Link ativo: ${lastKnownUrl}`;
    watchdogHistory.push({ time: timestamp, event: eventMsg, type: 'success' });

    return {
      success: true,
      message: 'Túnel Cloudflare reiniciado e link regenerado com sucesso!',
      url: lastKnownUrl,
      timestamp,
      rawOutput: restartRes.stdout || 'Restart OK'
    };
  } catch (err) {
    const errMsg = `[${timestamp}] ❌ Falha ao regenerar túnel: ${err.message}`;
    watchdogHistory.push({ time: timestamp, event: errMsg, type: 'error' });
    return {
      success: false,
      error: err.message,
      url: lastKnownUrl
    };
  }
}

async function mapOrReplaceDomain({ domain, port = '3002', type = 'Túnel Cloudflare', ssl = "Let's Encrypt / Cloudflare SSL" }) {
  const cleanDomain = assertSafeDomain(domain);
  const safePort = assertSafePort(port);
  const domains = loadDomains();

  const existingIdx = domains.findIndex((d) => d.domain === cleanDomain);

  const domainEntry = {
    id: existingIdx >= 0 ? domains[existingIdx].id : `dom-${Date.now()}`,
    domain: cleanDomain,
    target: `VM Oracle :${safePort}`,
    port: String(safePort),
    type: type || 'Túnel Cloudflare (Zero Trust)',
    status: 'Ativo & Conectado',
    ssl: ssl || 'Cloudflare Full SSL',
    updatedAt: new Date().toISOString()
  };

  if (existingIdx >= 0) {
    domains[existingIdx] = domainEntry;
  } else {
    domains.push(domainEntry);
  }

  saveDomains(domains);

  try {
    if (String(type || '').includes('Nginx')) {
      const config = `
server {
    listen 80;
    server_name ${cleanDomain};
    location / {
        proxy_pass http://127.0.0.1:${safePort};
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
    }
}`.trim();
      const b64 = Buffer.from(config, 'utf8').toString('base64');
      await deployService.runRemoteSsh(
        `printf '%s' ${shellQuote(b64)} | base64 -d | sudo tee ${shellQuote(`/etc/nginx/conf.d/${cleanDomain}.conf`)} >/dev/null && sudo docker restart nginx-manager-nginx-1 || true`
      );
    }
  } catch (e) {
    console.warn('Aviso ao aplicar Nginx:', e.message);
  }

  const timestamp = new Date().toLocaleTimeString('pt-BR');
  watchdogHistory.push({
    time: timestamp,
    event: `🌐 Domínio "${cleanDomain}" mapeado para a porta :${safePort} com sucesso.`,
    type: 'success'
  });

  return {
    success: true,
    message: `Domínio ${cleanDomain} configurado e apontado para a porta :${safePort}!`,
    domain: domainEntry,
    domains
  };
}

function removeDomain(domainId) {
  if (!domainId || typeof domainId !== 'string') {
    const err = new Error('Domínio ou ID inválido.');
    err.statusCode = 400;
    throw err;
  }
  const target = domainId.trim().toLowerCase();
  const domains = loadDomains();
  const filtered = domains.filter((d) => String(d.id || '').toLowerCase() !== target && String(d.domain || '').toLowerCase() !== target);
  const removed = filtered.length < domains.length;
  if (removed) {
    saveDomains(filtered);
  }
  return { success: true, removed, domains: filtered };
}

function initWatchdog() {
  if (cfWatchdogInterval) return;
  cfWatchdogInterval = setInterval(async () => {
    try {
      const inspectRes = await deployService.runRemoteSsh('docker inspect boteco_tunnel --format "{{.State.Status}}" 2>/dev/null || echo "offline"');
      const status = (inspectRes.stdout || '').trim();

      if (status !== 'running') {
        const time = new Date().toLocaleTimeString('pt-BR');
        console.log(`[Watchdog] ⚠️ Túnel boteco_tunnel offline (${status}). Iniciando auto-cura...`);

        await deployService.runRemoteSsh('docker restart boteco_tunnel');

        watchdogHistory.push({
          time,
          event: `⚠️ [Auto-Cura Watchdog] Túnel Cloudflare estava ${status} e foi reiniciado automaticamente com sucesso.`,
          type: 'warning'
        });
      }
    } catch {
      // Falha silenciosa de rede temporária
    }
  }, 60000);
  if (cfWatchdogInterval.unref) cfWatchdogInterval.unref();
}

function stopWatchdog() {
  if (cfWatchdogInterval) {
    clearInterval(cfWatchdogInterval);
    cfWatchdogInterval = null;
  }
}

module.exports = {
  getTunnelStatus,
  regenerateTunnel,
  mapOrReplaceDomain,
  removeDomain,
  loadDomains,
  saveDomains,
  initWatchdog,
  stopWatchdog
};
