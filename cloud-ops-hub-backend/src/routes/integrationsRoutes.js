/**
 * integrationsRoutes.js — Rotas de Integrações Externas
 */

const oracleScraper = require('../oracleScraper');
const cloudflareService = require('../cloudflareService');
const migrationService = require('../migrationService');
const vercelService = require('../vercelService');
const renderService = require('../renderService');
const cronService = require('../cronService');
const watchdogService = require('../watchdogService');
const backupService = require('../backupService');
const storageService = require('../storageService');
const auditService = require('../auditService');
const deployService = require('../deployService');
const nodeRegistry = require('../nodeRegistry');
const { extractClientIp, assertSafeDomain, assertSafePort } = require('../security');

function guardAdminCapability(request, reply, capability, { allowDefaultOracleProd = false, defaultNodeId = null, includePortAndUser = false } = {}) {
  const body = request.body || {};
  const query = request.query || {};
  const serverId = body.serverId || query.serverId;
  const ip = body.ip || query.ip;
  const port = body.port ?? query.port;
  const user = body.user || query.user;

  if (!serverId && !ip && (!includePortAndUser || (port === undefined && !user)) && defaultNodeId) {
    const defNode = nodeRegistry.getNodeById(defaultNodeId);
    const capCheck = nodeRegistry.assertNodeCapability(defNode, capability);
    if (!capCheck.ok) {
      reply.code(capCheck.status).send({ success: false, error: capCheck.error });
      return null;
    }
    return defNode;
  }

  const resolved = nodeRegistry.resolveAdminNode(
    {
      serverId,
      ip,
      ...(includePortAndUser ? { port, user } : {})
    },
    { allowDefaultOracleProd }
  );
  if (!resolved.ok) {
    reply.code(resolved.status).send({ success: false, error: resolved.error });
    return null;
  }
  const capCheck = nodeRegistry.assertNodeCapability(resolved.node, capability);
  if (!capCheck.ok) {
    reply.code(capCheck.status).send({ success: false, error: capCheck.error });
    return null;
  }
  return resolved.node;
}

function maskSecret(val) {
  if (!val || typeof val !== 'string') return '';
  return val.length <= 8 ? '********' : `${val.slice(0, 4)}****${val.slice(-4)}`;
}

function formatVercelConfigResponse(cfg = {}) {
  const maskedTok = maskSecret(cfg.token);
  const maskedHook = maskSecret(cfg.deployHookUrl);
  return {
    projectName: cfg.projectName || '',
    teamId: cfg.teamId || '',
    productionDomain: cfg.productionDomain || '',
    deployHookUrl: maskedHook,
    hasDeployHook: Boolean(cfg.deployHookUrl),
    token: maskedTok,
    maskedToken: maskedTok,
    hasToken: Boolean(cfg.token),
    configured: Boolean(cfg.token || cfg.deployHookUrl)
  };
}

function formatRenderConfigResponse(cfg = {}) {
  const masked = maskSecret(cfg.apiKey);
  return {
    ownerId: cfg.ownerId || '',
    serviceId: cfg.serviceId || '',
    serviceName: cfg.serviceName || '',
    antiSleepEnabled: Boolean(cfg.antiSleepEnabled),
    antiSleepUrl: cfg.antiSleepUrl || '',
    antiSleepIntervalMin: Number(cfg.antiSleepIntervalMin) || 10,
    configured: Boolean(cfg.apiKey),
    hasApiKey: Boolean(cfg.apiKey),
    maskedKey: masked,
    apiKey: masked
  };
}

async function integrationsRoutes(fastify, options) {
  // ==========================================
  // ORACLE SCRAPER & AUTOMAÇÃO AMPERE A1
  // ==========================================
  fastify.get('/api/oracle/scraper/status', async () => {
    return oracleScraper.getScraperStatus();
  });

  fastify.get('/api/oracle/scraper/cloud-status', async (request, reply) => {
    const targetNode = guardAdminCapability(request, reply, 'bots', {
      defaultNodeId: 'oracle-micro-02',
      includePortAndUser: true
    });
    if (!targetNode) return;

    try {
      const res = await deployService.runRemoteSsh(
        'systemctl is-active cloudops-scraper.service && cat /home/ubuntu/cloudops-scraper/state.json',
        targetNode.ip
      );
      const stdout = res.stdout || '';
      if (!stdout) {
        return {
          success: false,
          isRunning: false,
          status: 'Indisponível (cloudops-micro-02)',
          recentLogs: []
        };
      }

      const isActive = stdout.startsWith('active');
      const jsonStart = stdout.indexOf('{');
      if (jsonStart !== -1) {
        try {
          const parsed = JSON.parse(stdout.slice(jsonStart));
          return {
            success: true,
            ...parsed,
            isRunning: isActive,
            status: isActive ? 'Ativo na Nuvem (cloudops-micro-02)' : 'Pausado na Nuvem'
          };
        } catch {}
      }
      return { success: true, isRunning: isActive, status: isActive ? 'Ativo na Nuvem' : 'Pausado na Nuvem' };
    } catch (err) {
      return reply.code(502).send({
        success: false,
        isRunning: false,
        status: 'Erro ao consultar cloudops-micro-02',
        error: err.message,
        recentLogs: []
      });
    }
  });

  fastify.post('/api/oracle/scraper/start', async (request, reply) => {
    const { intervalSeconds } = request.body || {};
    if (intervalSeconds !== undefined) {
      const parsed = Number(intervalSeconds);
      if (!Number.isFinite(parsed) || parsed < 5 || parsed > 3600) {
        return reply.code(400).send({
          success: false,
          error: 'intervalSeconds deve ser um número entre 5 e 3600.'
        });
      }
      return oracleScraper.startScraper(Math.floor(parsed));
    }
    return oracleScraper.startScraper(15);
  });

  fastify.post('/api/oracle/scraper/stop', async () => {
    return oracleScraper.stopScraper();
  });

  fastify.post('/api/oracle/scraper/test-whatsapp', async () => {
    const res = await oracleScraper.sendWhatsAppNotification('🧪 *CloudOps Hub:* Teste de notificação de alerta via WhatsApp realizado com sucesso!');
    return { success: res };
  });

  // ==========================================
  // CLOUDFLARE ZERO TRUST TUNNELS
  // ==========================================
  fastify.get('/api/cloudflare/status', async (request, reply) => {
    if (!guardAdminCapability(request, reply, 'cloudflare', { allowDefaultOracleProd: true, includePortAndUser: true })) return;
    return cloudflareService.getTunnelStatus();
  });

  fastify.post('/api/cloudflare/regenerate', async (request, reply) => {
    if (!guardAdminCapability(request, reply, 'cloudflare', { allowDefaultOracleProd: true, includePortAndUser: true })) return;
    return cloudflareService.regenerateTunnel();
  });

  fastify.post('/api/cloudflare/map-domain', async (request, reply) => {
    if (!guardAdminCapability(request, reply, 'cloudflare', { allowDefaultOracleProd: true, includePortAndUser: false })) return;
    const { domain, targetPort, port, type, ssl } = request.body || {};
    const rawPort = targetPort ?? port;
    if (!domain || rawPort === undefined || rawPort === null || rawPort === '') {
      return reply.code(400).send({ success: false, error: 'Domínio e porta destino são obrigatórios.' });
    }

    try {
      const cleanDomain = assertSafeDomain(domain);
      const safePort = assertSafePort(rawPort);
      const res = await cloudflareService.mapOrReplaceDomain({
        domain: cleanDomain,
        port: String(safePort),
        type,
        ssl
      });

      auditService.logEvent({
        user: request.user?.email || 'system',
        action: 'CLOUDFLARE_MAP_DOMAIN',
        target: `${cleanDomain}:${safePort}`,
        ip: extractClientIp(request),
        status: 'SUCCESS'
      });

      return res;
    } catch (err) {
      return reply.code(err.statusCode || 400).send({ success: false, error: err.message });
    }
  });

  fastify.post('/api/cloudflare/delete-domain', async (request, reply) => {
    if (!guardAdminCapability(request, reply, 'cloudflare', { allowDefaultOracleProd: true, includePortAndUser: false })) return;
    const { domain, domainId } = request.body || {};
    const target = String(domain || domainId || '').trim();
    if (!target) {
      return reply.code(400).send({ success: false, error: 'Domínio ou ID é obrigatório.' });
    }

    try {
      const res = cloudflareService.removeDomain(target);
      if (!res.removed) {
        return reply.code(404).send({ success: false, error: 'Domínio não encontrado.' });
      }

      auditService.logEvent({
        user: request.user?.email || 'system',
        action: 'CLOUDFLARE_DELETE_DOMAIN',
        target,
        ip: extractClientIp(request),
        status: 'SUCCESS'
      });

      return res;
    } catch (err) {
      return reply.code(err.statusCode || 400).send({ success: false, error: err.message });
    }
  });

  // ==========================================
  // MIGRAÇÃO MULTI-CLOUD (OCI -> HOSTINGER / AWS)
  // ==========================================
  fastify.get('/api/migration/projects', async (request, reply) => {
    if (!guardAdminCapability(request, reply, 'migration', { allowDefaultOracleProd: true, includePortAndUser: true })) return;
    return migrationService.getDetectedVmProjects();
  });

  fastify.get('/api/migration/estimate', async (request) => {
    const { project } = request.query || {};
    return migrationService.getMigrationEstimate(project);
  });

  fastify.get('/api/migration/targets', async () => {
    return { targets: migrationService.loadTargets() };
  });

  fastify.post('/api/migration/targets', async (request, reply) => {
    try {
      return migrationService.addOrUpdateTarget(request.body || {});
    } catch (err) {
      return reply.code(err.statusCode || 400).send({ success: false, error: err.message });
    }
  });

  fastify.post('/api/migration/test-target', async (request, reply) => {
    const { host, port, user, privateKey, password } = request.body || {};
    const result = await migrationService.testTargetSsh({ host, port, user, privateKey, password });
    const { statusCode, ...payload } = result || {};
    if (!payload.ok) {
      return reply.code(statusCode || 400).send({ success: false, ok: false, ...payload });
    }
    return { success: true, ...payload };
  });

  fastify.post('/api/migration/generate-terraform', async (request, reply) => {
    const { host, provider, project } = request.body || {};
    try {
      const terraformCode = migrationService.generateTerraformScript({ host, provider, project });
      return { code: terraformCode };
    } catch (err) {
      return reply.code(err.statusCode || 400).send({ success: false, error: err.message });
    }
  });

  fastify.post('/api/migration/execute', async (request, reply) => {
    const {
      projectId,
      targetHost,
      targetPort,
      targetUser,
      targetAuthType,
      targetPassword,
      targetKey,
      targetProvider,
      components
    } = request.body || {};

    try {
      return await migrationService.executeMigrationPipeline({
        projectId,
        targetHost,
        targetPort,
        targetUser,
        targetAuthType,
        targetPassword,
        targetKey,
        targetProvider,
        components,
        actorEmail: request.user?.email || 'system',
        clientIp: extractClientIp(request)
      });
    } catch (err) {
      return reply.code(err.statusCode || 400).send({ success: false, error: err.message });
    }
  });

  // ==========================================
  // VERCEL EDGE & FRONTEND
  // ==========================================
  fastify.get('/api/vercel/config', async () => {
    const cfg = await vercelService.getVercelConfig();
    return formatVercelConfigResponse(cfg);
  });

  fastify.post('/api/vercel/config', async (request) => {
    const saved = await vercelService.saveVercelConfig(request.body || {});
    return { success: true, ...formatVercelConfigResponse(saved) };
  });

  fastify.post('/api/vercel/test-token', async (request) => {
    const { token } = request.body || {};
    return await vercelService.testToken(token);
  });

  fastify.get('/api/vercel/deployments', async (request) => {
    const { limit = 10, project, projectName } = request.query || {};
    const parsedLimit = Number.parseInt(limit, 10);
    const safeLimit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 100) : 10;
    const token = request.headers['x-vercel-token'] || '';
    return vercelService.getDeployments(safeLimit, token, project || projectName || '');
  });

  fastify.post('/api/vercel/redeploy', async (request, reply) => {
    const { deploymentId, project, projectName } = request.body || {};
    const token = request.headers['x-vercel-token'] || '';
    try {
      return await vercelService.triggerRedeploy({
        deploymentId,
        userToken: token,
        projectName: project || projectName
      });
    } catch (err) {
      return reply.status(500).send({ success: false, error: err.message });
    }
  });

  // ==========================================
  // RENDER PAAS & MICROSERVICES
  // ==========================================
  fastify.get('/api/render/config', async () => {
    const cfg = await renderService.getRenderConfig();
    return formatRenderConfigResponse(cfg);
  });

  fastify.post('/api/render/config', async (request) => {
    const saved = await renderService.saveRenderConfig(request.body || {});
    return { success: true, ...formatRenderConfigResponse(saved) };
  });

  fastify.post('/api/render/test-token', async (request) => {
    const { apiKey } = request.body || {};
    return await renderService.testToken(apiKey);
  });

  fastify.get('/api/render/services', async (request, reply) => {
    const apiKey = request.headers['x-render-key'] || '';
    try {
      const services = await renderService.getServices(20, apiKey);
      return { services };
    } catch (err) {
      return reply.status(500).send({ error: err.message });
    }
  });

  fastify.get('/api/render/services/:serviceId/deploys', async (request, reply) => {
    const { serviceId } = request.params || {};
    const { limit = 10 } = request.query || {};
    const apiKey = request.headers['x-render-key'] || '';
    try {
      return await renderService.getServiceDeploys(serviceId, Number(limit), apiKey);
    } catch (err) {
      return reply.status(err.statusCode || 500).send({ error: err.message });
    }
  });

  fastify.post('/api/render/services/:serviceId/deploys', async (request, reply) => {
    const { serviceId } = request.params || {};
    const { clearCache = false } = request.body || {};
    const apiKey = request.headers['x-render-key'] || '';
    try {
      return await renderService.triggerDeploy(serviceId, clearCache, apiKey);
    } catch (err) {
      return reply.status(err.statusCode || 500).send({ success: false, error: err.message });
    }
  });

  fastify.post('/api/render/services/:serviceId/restart', async (request, reply) => {
    const { serviceId } = request.params || {};
    const apiKey = request.headers['x-render-key'] || '';
    try {
      return await renderService.restartService(serviceId, apiKey);
    } catch (err) {
      return reply.status(err.statusCode || 500).send({ success: false, error: err.message });
    }
  });

  // ==========================================
  // CRON JOBS & ANTI-SLEEP
  // ==========================================
  fastify.get('/api/cron/jobs', async () => {
    return { jobs: cronService.getJobs() };
  });

  fastify.post('/api/cron/jobs', async (request, reply) => {
    try {
      const job = await cronService.createJob(request.body || {});
      return { success: true, job };
    } catch (err) {
      return reply.status(err.statusCode || 400).send({ success: false, error: err.message });
    }
  });

  fastify.put('/api/cron/jobs/:id/toggle', async (request, reply) => {
    const { id } = request.params;
    const updated = cronService.toggleJob(id);
    if (!updated) return reply.status(404).send({ error: 'Job não encontrado.' });
    return { success: true, job: updated };
  });

  fastify.delete('/api/cron/jobs/:id', async (request) => {
    const { id } = request.params;
    const ok = cronService.deleteJob(id);
    return { success: ok };
  });

  fastify.post('/api/cron/jobs/:id/run-now', async (request, reply) => {
    const { id } = request.params;
    try {
      const res = await cronService.runJobNow(id);
      return { success: true, ...res };
    } catch (err) {
      const status = err.statusCode || (err.message && err.message.includes('não encontrado') ? 404 : 500);
      return reply.status(status).send({ success: false, error: err.message });
    }
  });

  // ==========================================
  // SRE WATCHDOG 24/7 (WHATSAPP CALLMEBOT)
  // ==========================================
  fastify.get('/api/watchdog/status', async () => {
    return { success: true, ...watchdogService.getWatchdogStatus() };
  });

  fastify.post('/api/watchdog/test-alert', async () => {
    const res = await watchdogService.testAlert();
    return { success: true, ...res };
  });

  fastify.post('/api/watchdog/check-now', async () => {
    await watchdogService.runHealthCheck();
    return { success: true, ...watchdogService.getWatchdogStatus() };
  });

  // ==========================================
  // BACKUPS MYSQL & DUMPS
  // ==========================================
  fastify.post('/api/backups/create', async (request, reply) => {
    const clientIp = extractClientIp(request);
    try {
      const res = await backupService.createBackup();
      auditService.logEvent({
        user: request.user?.email || 'system',
        action: 'CREATE_BACKUP',
        target: 'boteco_db',
        ip: clientIp,
        status: 'SUCCESS'
      });
      return res;
    } catch (err) {
      return reply.status(500).send({ success: false, error: err.message });
    }
  });

  fastify.get('/api/backups', async (request, reply) => {
    try {
      const backups = await backupService.listBackups();
      return { success: true, backups };
    } catch (err) {
      return reply.status(500).send({ success: false, error: err.message });
    }
  });

  // ==========================================
  // ORACLE OBJECT STORAGE & FOTOS DO CLIENTE
  // ==========================================
  fastify.get('/api/storage/objects', async (request, reply) => {
    try {
      const data = await storageService.listStorageObjects();
      return data;
    } catch (err) {
      return reply.status(500).send({ success: false, error: err.message });
    }
  });

  // ==========================================
  // AUTO APPLY JOB BOT (VM CLOUDOPS-MICRO-02)
  // ==========================================
  fastify.get('/api/bots/job-bot/status', async (request, reply) => {
    const targetNode = guardAdminCapability(request, reply, 'bots', {
      defaultNodeId: 'oracle-micro-02',
      includePortAndUser: true
    });
    if (!targetNode) return;
    const microIp = targetNode.ip;
    try {
      const res = await deployService.runRemoteSsh(
        "[ -f /home/ubuntu/auto_apply_bot/.paused ] && echo 'PAUSED' || echo 'ACTIVE'; cat /home/ubuntu/auto_apply_bot/applications_history.json 2>/dev/null || echo '{}'",
        microIp
      );
      const stdout = res.stdout || '';
      if (!stdout) {
        return reply.code(502).send({ success: false, host: 'cloudops-micro-02', ip: microIp, error: 'Sem resposta da VM cloudops-micro-02.' });
      }

      const lines = stdout.split('\n');
      const isPaused = (lines[0] || '').includes('PAUSED');
      let applications = [];
      let totalJobsFound = 0;
      let totalApplied = 0;
      let lastScan = 'Recém-executado';

      const jsonStr = lines.slice(1).join('\n').trim();
      if (jsonStr) {
        try {
          const parsed = JSON.parse(jsonStr);
          const appList = Object.values(parsed);
          totalJobsFound = appList.length;
          totalApplied = appList.filter((a) => a.status && (a.status.includes('applied') || a.status.includes('ready'))).length;
          applications = appList.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());
          if (applications[0] && applications[0].timestamp) {
            const dt = new Date(applications[0].timestamp);
            lastScan = dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
          }
        } catch {}
      }

      return {
        success: true,
        host: 'cloudops-micro-02',
        ip: microIp,
        paused: isPaused,
        status: isPaused ? 'Pausado na Nuvem' : 'Ativo (Aplicando 24/7 na Nuvem)',
        totalJobsFound,
        totalApplied,
        applications,
        lastScan: `Hoje às ${lastScan}`
      };
    } catch (err) {
      return reply.code(502).send({ success: false, host: 'cloudops-micro-02', ip: microIp, error: err.message });
    }
  });

  fastify.get('/api/bots/job-bot/applications', async (request, reply) => {
    const targetNode = guardAdminCapability(request, reply, 'bots', {
      defaultNodeId: 'oracle-micro-02',
      includePortAndUser: true
    });
    if (!targetNode) return;
    const microIp = targetNode.ip;
    try {
      const res = await deployService.runRemoteSsh(
        "cat /home/ubuntu/auto_apply_bot/applications_history.json 2>/dev/null || echo '{}'",
        microIp
      );
      if (!res.stdout) return { success: false, applications: [] };
      try {
        const parsed = JSON.parse(res.stdout);
        const apps = Object.values(parsed).sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());
        return { success: true, count: apps.length, applications: apps };
      } catch {
        return { success: true, count: 0, applications: [] };
      }
    } catch (err) {
      return reply.code(502).send({ success: false, applications: [], error: err.message });
    }
  });

  fastify.post('/api/bots/job-bot/toggle', async (request, reply) => {
    const targetNode = guardAdminCapability(request, reply, 'bots', {
      defaultNodeId: 'oracle-micro-02',
      includePortAndUser: true
    });
    if (!targetNode) return;
    const { paused } = request.body || {};
    const microIp = targetNode.ip;
    const remoteCmd = paused
      ? 'touch /home/ubuntu/auto_apply_bot/.paused'
      : 'rm -f /home/ubuntu/auto_apply_bot/.paused';

    try {
      const res = await deployService.runRemoteSsh(remoteCmd, microIp);
      return {
        success: res.code === 0,
        paused: !!paused,
        message: paused ? 'Robô pausado na VM com sucesso' : 'Robô retomado na VM com sucesso'
      };
    } catch (err) {
      return reply.code(502).send({ success: false, paused: !!paused, error: err.message });
    }
  });

  fastify.post('/api/bots/job-bot/scan', async (request, reply) => {
    const targetNode = guardAdminCapability(request, reply, 'bots', {
      defaultNodeId: 'oracle-micro-02',
      includePortAndUser: true
    });
    if (!targetNode) return;
    const { mode = 'all', limit = 6 } = request.body || {};
    const microIp = targetNode.ip;

    if (!['all', 'ats'].includes(mode)) {
      return reply.code(400).send({ success: false, error: 'Modo inválido (permitidos: all, ats).' });
    }
    const parsedLimit = Number.parseInt(limit, 10);
    if (limit !== undefined && (!Number.isFinite(parsedLimit) || parsedLimit < 1 || parsedLimit > 50)) {
      return reply.code(400).send({ success: false, error: 'limit deve ser um inteiro entre 1 e 50.' });
    }

    const flag = mode === 'ats' ? '--ats' : '--scan';
    const safeLimit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 50) : 6;
    const innerCmd = `python3 /home/ubuntu/auto_apply_bot/bot_runner.py ${flag} --limit ${safeLimit}`;

    try {
      const res = await deployService.runRemoteSsh(innerCmd, microIp);
      return {
        success: res.code === 0,
        output: res.stdout || res.stderr,
        error: res.code !== 0 ? (res.stderr || `Exit code ${res.code}`) : null
      };
    } catch (err) {
      return reply.code(502).send({ success: false, output: '', error: err.message });
    }
  });
}

module.exports = integrationsRoutes;
