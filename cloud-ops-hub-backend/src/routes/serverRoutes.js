/**
 * serverRoutes.js — Gestão de Servidores, Telemetria da VM, Execução SSH e Nginx
 */

const fs = require('fs');
const { Client } = require('ssh2');
const http = require('http');
const deployService = require('../deployService');
const userServerService = require('../userServerService');
const auditService = require('../auditService');
const nodeRegistry = require('../nodeRegistry');
const { sanitizeBashCommand, extractClientIp, assertSafePort, isValidHostOrDomain } = require('../security');

function parseServerOutput(output, ip, user) {
  const text = String(output || '');
  const memMatch = text.match(/Mem:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
  if (!memMatch) {
    return { parseError: true };
  }

  const totalRam = parseInt(memMatch[1], 10);
  const usedRam = parseInt(memMatch[2], 10);
  const freeRam = parseInt(memMatch[3], 10);
  const cacheRam = parseInt(memMatch[5], 10);
  const availRam = parseInt(memMatch[6], 10);
  const ramPct = Math.round((usedRam / (totalRam || 1)) * 100);
  const cachePct = Math.round((cacheRam / (totalRam || 1)) * 100);

  const diskMatch = text.match(/([0-9.]+[KMGT]?)\s+([0-9.]+[KMGT]?)\s+([0-9.]+[KMGT]?)\s+(\d+)%/);
  const diskTotal = diskMatch ? diskMatch[1].replace(/[A-Za-z]/g, '') : null;
  const diskUsed = diskMatch ? diskMatch[2].replace(/[A-Za-z]/g, '') : null;
  const diskPct = diskMatch ? diskMatch[4] : null;

  const containers = [];
  const lines = text.split('\n');
  let inDocker = false;
  for (const line of lines) {
    if (line.includes('NAMES') && line.includes('STATUS')) {
      inDocker = true;
      continue;
    }
    if (inDocker && line.trim()) {
      const parts = line.trim().split(/\s{2,}/);
      const cName = parts[0] || 'container';
      const cStatus = parts[1] || 'Running';
      const cPorts = parts[2] || '-';
      containers.push({
        name: cName,
        image: cName.includes('boteco') ? 'node:20-alpine' : cName.includes('db') ? 'mysql:8.0' : 'docker/image',
        status: cStatus.toLowerCase().includes('up') ? 'Running' : 'Exited',
        port: cPorts,
        cpu: '0.4%',
        memory: '35 MB',
        color: cStatus.toLowerCase().includes('up') ? 'emerald' : 'red'
      });
    }
  }

  return {
    success: true,
    server: {
      ip,
      user,
      status: 'Healthy',
      ramTotal: String(totalRam),
      ramUsed: String(usedRam),
      ram: String(ramPct),
      cacheUsed: String(cacheRam),
      cachePct: String(cachePct),
      ramFree: String(freeRam),
      ramAvail: String(availRam),
      diskTotal: diskTotal !== null ? String(diskTotal) : null,
      diskUsed: diskUsed !== null ? String(diskUsed) : null,
      disk: diskPct !== null ? String(diskPct) : null,
      cpu: null
    },
    containers,
    telemetryRaw: text
  };
}

function execViaSsh2({ host, port = 22, username = 'ubuntu', privateKey, command, readyTimeout = 10000, commandTimeoutMs = 20000 }) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { conn.end(); } catch {}
      const err = new Error('Timeout ao executar comando SSH.');
      err.isTimeout = true;
      reject(err);
    }, commandTimeoutMs);
    if (timer.unref) timer.unref();

    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            conn.end();
            reject(err);
          }
          return;
        }
        let stdout = '';
        let stderr = '';
        stream.on('data', (d) => { stdout += d.toString(); });
        stream.stderr.on('data', (d) => { stderr += d.toString(); });
        stream.on('close', (code) => {
          clearTimeout(timer);
          conn.end();
          if (settled) return;
          settled = true;
          resolve({
            stdout: stdout.trim(),
            stderr: stderr.trim(),
            code: typeof code === 'number' ? code : 0
          });
        });
      });
    }).on('error', (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (err.code === 'ETIMEDOUT' || /timed out/i.test(err.message || '') || err.level === 'client-timeout') {
        err.isTimeout = true;
      }
      reject(err);
    }).connect({
      host,
      port: Number(port) || 22,
      username,
      privateKey: String(privateKey).trim(),
      readyTimeout
    });
  });
}

function isAdminUser(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'master'));
}

async function serverRoutes(fastify, options) {
  // Proxy transparente para o microsserviço de Controle Financeiro
  fastify.all('/api/finance/*', async (request, reply) => {
    const targetPath = request.url;
    const financePort = Number(process.env.FINANCE_PORT) || 3006;
    const method = request.method.toUpperCase();
    const hasBody = !['GET', 'HEAD'].includes(method) && request.body !== undefined && request.body !== null;
    const postBody = hasBody
      ? (Buffer.isBuffer(request.body) ? request.body : (typeof request.body === 'string' ? request.body : JSON.stringify(request.body)))
      : null;

    const forwardHeaders = {};
    for (const h of ['authorization', 'accept', 'accept-language', 'user-agent', 'content-type']) {
      if (request.headers[h]) forwardHeaders[h] = request.headers[h];
    }
    if (postBody !== null) {
      if (!forwardHeaders['content-type']) forwardHeaders['content-type'] = 'application/json';
      forwardHeaders['content-length'] = Buffer.byteLength(postBody);
    }

    return new Promise((resolve) => {
      let finished = false;
      const done = (statusCode, payload, contentType) => {
        if (finished) return;
        finished = true;
        if (contentType) reply.header('content-type', contentType);
        reply.code(statusCode);
        resolve(payload);
      };

      const req = http.request({
        hostname: '127.0.0.1',
        port: financePort,
        path: targetPath,
        method,
        headers: forwardHeaders,
        timeout: 10000
      }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const upstreamCt = res.headers['content-type'] || '';
          if (res.statusCode === 204 || res.statusCode === 304 || buf.length === 0) {
            return done(res.statusCode || 200, '', upstreamCt);
          }
          if (upstreamCt.includes('application/json')) {
            try {
              return done(res.statusCode || 200, JSON.parse(buf.toString('utf8')), upstreamCt);
            } catch {
              return done(res.statusCode || 200, buf.toString('utf8'), upstreamCt);
            }
          }
          return done(res.statusCode || 200, buf, upstreamCt);
        });
      });

      req.on('timeout', () => {
        req.destroy();
        done(504, { success: false, error: `Timeout ao contatar backend financeiro (porta ${financePort})` }, 'application/json');
      });

      req.on('error', (err) => {
        done(502, { success: false, error: `Falha ao contatar backend financeiro (porta ${financePort}): ${err.message}` }, 'application/json');
      });

      if (postBody !== null) {
        req.write(postBody);
      }
      req.end();
    });
  });

  // Visão Geral Consolidada (escopada por papel)
  fastify.get('/api/servers/overview', async (request) => {
    if (!isAdminUser(request.user)) {
      const userServers = await userServerService.listUserServers(request.user?.id);
      return {
        success: true,
        servers: userServers,
        autonomousDb: null,
        timestamp: new Date().toISOString()
      };
    }

    const servers = ['oracle-prod', 'oracle-micro-02', 's23fe-homelab']
      .map((id) => nodeRegistry.toPublicNodeSummary(nodeRegistry.getNodeById(id)));

    const autonomousDb = {
      name: 'CLOUDOPSHUB',
      type: 'Oracle Autonomous Transaction Processing (ATP)',
      badge: 'Always Free',
      specs: '20 GB NVMe · 1 OCPU · Exadata PDB · mTLS :1522',
      status: 'AVAILABLE',
      sqlWebUrl: 'https://G31AC88BC331093-CLOUDOPSHUB.adb.sa-saopaulo-1.oraclecloudapps.com/ords/sql-developer'
    };

    return {
      success: true,
      servers,
      autonomousDb,
      timestamp: new Date().toISOString()
    };
  });

  // Telemetria em tempo real do Galaxy S23 FE via Túnel Reverso (127.0.0.1:18022)
  fastify.get('/api/servers/s23fe-metrics', async (request, reply) => {
    const s23Node = nodeRegistry.getNodeById('s23fe-homelab');
    const privateKey = nodeRegistry.getNodePrivateKey(s23Node);
    if (!privateKey) {
      return reply.status(503).send({ success: false, error: 'Chave SSH do S23 FE não encontrada.' });
    }

    try {
      const res = await execViaSsh2({
        host: s23Node.ip,
        port: s23Node.port,
        username: s23Node.user,
        privateKey,
        command: 'free -m && df -h /data/data/com.termux/files/home && uptime',
        readyTimeout: 6000,
        commandTimeoutMs: 10000
      });

      const output = res.stdout || '';
      const memMatch = output.match(/Mem:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
      if (!memMatch) {
        return reply.status(502).send({ success: false, error: 'Saída de memória inválida do túnel S23 FE.' });
      }

      const totalRam = parseInt(memMatch[1], 10);
      const usedRam = parseInt(memMatch[2], 10);
      const cacheRam = parseInt(memMatch[5], 10);
      const ramPct = Math.round((usedRam / (totalRam || 1)) * 100);
      const cachePct = Math.round((cacheRam / (totalRam || 1)) * 100);

      const diskMatch = output.match(/([0-9.]+)[GMKT]?\s+([0-9.]+)[GMKT]?\s+([0-9.]+)[GMKT]?\s+(\d+)%/);
      const diskTotal = diskMatch ? diskMatch[1] : null;
      const diskUsed = diskMatch ? diskMatch[2] : null;
      const diskPct = diskMatch ? diskMatch[4] : null;
      const loadMatch = output.match(/load average:\s*([0-9.]+)/);
      const cpuPct = loadMatch ? String(Math.min(99, Math.max(2, Math.round(parseFloat(loadMatch[1]) * 12)))) : null;

      return {
        success: true,
        metrics: {
          cpu: cpuPct,
          ram: String(ramPct),
          ramUsed: String(usedRam),
          ramTotal: String(totalRam),
          cacheUsed: String(cacheRam),
          cachePct: String(cachePct),
          disk: diskPct !== null ? String(diskPct) : null,
          diskUsed: diskUsed !== null ? String(diskUsed) : null,
          diskTotal: diskTotal !== null ? String(diskTotal) : null,
          status: 'Healthy'
        }
      };
    } catch (err) {
      const code = err.isTimeout ? 504 : 502;
      return reply.status(code).send({ success: false, error: 'Túnel S23 FE offline: ' + err.message });
    }
  });

  // Conectar na VM via SSH Real
  fastify.post('/api/servers/connect', async (request, reply) => {
    const { ip, port, user = 'ubuntu', privateKey, serverId } = request.body || {};
    let safePort = 22;
    if (port !== undefined) {
      try {
        safePort = assertSafePort(port);
      } catch (err) {
        return reply.status(err.statusCode || 400).send({ success: false, error: err.message });
      }
    }

    if (!isAdminUser(request.user)) {
      const cleanIp = typeof ip === 'string' ? ip.trim() : '';
      if (!cleanIp || !privateKey) {
        return reply.status(400).send({ success: false, error: 'IP e chave privada SSH sao obrigatorios.' });
      }
      if (!isValidHostOrDomain(cleanIp)) {
        return reply.status(400).send({ success: false, error: 'Endereço IP ou domínio inválido.' });
      }
      try {
        const res = await execViaSsh2({
          host: cleanIp,
          port: safePort,
          username: String(user || 'ubuntu').trim(),
          privateKey,
          command: 'free -m && df -h / && docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"',
          readyTimeout: 10000,
          commandTimeoutMs: 15000
        });
        const parsed = parseServerOutput(res.stdout, cleanIp, String(user || 'ubuntu').trim());
        if (parsed.parseError) {
          return reply.status(502).send({ success: false, error: 'Falha ao coletar telemetria SSH válida.' });
        }
        return parsed;
      } catch (err) {
        const isTimeout = Boolean(err.isTimeout || err.code === 'ETIMEDOUT');
        return reply.status(isTimeout ? 504 : 502).send({ success: false, error: 'Falha na conexao SSH: ' + err.message });
      }
    }

    const resolved = nodeRegistry.resolveAdminNode({ serverId, ip, port: port !== undefined ? safePort : undefined, user });
    if (!resolved.ok) {
      return reply.status(resolved.status).send({ success: false, error: resolved.error });
    }

    const node = resolved.node;
    if (node && node.id === 's23fe-homelab') {
      const s23Key = nodeRegistry.getNodePrivateKey(node) || (privateKey ? String(privateKey).trim() : '');
      if (!s23Key) {
        return reply.status(503).send({ success: false, error: 'Chave SSH do S23 FE não configurada.' });
      }
      try {
        const res = await execViaSsh2({
          host: node.ip,
          port: node.port,
          username: node.user,
          privateKey: s23Key,
          command: 'free -m && df -h /data/data/com.termux/files/home',
          readyTimeout: 10000,
          commandTimeoutMs: 15000
        });
        const parsed = parseServerOutput(res.stdout, node.ip, node.user);
        if (parsed.parseError) {
          return reply.status(502).send({ success: false, error: 'Falha ao coletar telemetria SSH válida do S23 FE.' });
        }
        parsed.containers = [];
        return parsed;
      } catch (err) {
        const isTimeout = Boolean(err.isTimeout || err.code === 'ETIMEDOUT');
        return reply.status(isTimeout ? 504 : 502).send({ success: false, error: 'Falha na conexao SSH S23 FE: ' + err.message });
      }
    }

    if (node) {
      try {
        const cmd = 'free -m && df -h / && docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"';
        let res;
        if (process.platform === 'linux') {
          res = await deployService.runRemoteSsh(cmd, node.ip);
        } else {
          const nodeKey = nodeRegistry.getNodePrivateKey(node) || (privateKey ? String(privateKey).trim() : '');
          if (!nodeKey) {
            return reply.status(503).send({ success: false, error: 'Chave SSH da VM não configurada.' });
          }
          res = await execViaSsh2({
            host: node.ip,
            port: node.port,
            username: node.user,
            privateKey: nodeKey,
            command: cmd,
            readyTimeout: 10000,
            commandTimeoutMs: 15000
          });
        }
        const parsed = parseServerOutput(res.stdout, node.ip, node.user);
        if (parsed.parseError) {
          return reply.status(502).send({ success: false, error: 'Falha ao coletar telemetria SSH válida.' });
        }
        return parsed;
      } catch (err) {
        const isTimeout = Boolean(err.isTimeout || err.code === 'ETIMEDOUT');
        return reply.status(isTimeout ? 504 : 502).send({ success: false, error: 'Falha na conexao SSH: ' + err.message });
      }
    }

    const cleanCustomIp = typeof ip === 'string' ? ip.trim() : '';
    if (!cleanCustomIp || !privateKey) {
      return reply.status(400).send({ success: false, error: 'IP e chave privada SSH sao obrigatorios.' });
    }
    if (!isValidHostOrDomain(cleanCustomIp)) {
      return reply.status(400).send({ success: false, error: 'Endereço IP ou domínio inválido.' });
    }

    try {
      const res = await execViaSsh2({
        host: cleanCustomIp,
        port: safePort,
        username: String(user || 'ubuntu').trim(),
        privateKey,
        command: 'free -m && df -h / && docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"',
        readyTimeout: 10000,
        commandTimeoutMs: 15000
      });
      const parsed = parseServerOutput(res.stdout, cleanCustomIp, String(user || 'ubuntu').trim());
      if (parsed.parseError) {
        return reply.status(502).send({ success: false, error: 'Falha ao coletar telemetria SSH válida.' });
      }
      return parsed;
    } catch (err) {
      const isTimeout = Boolean(err.isTimeout || err.code === 'ETIMEDOUT');
      return reply.status(isTimeout ? 504 : 502).send({ success: false, error: 'Falha na conexao SSH: ' + err.message });
    }
  });

  // Endpoints de Métricas Históricas no Oracle ATP (Time-Series)
  const oracleMetricsService = require('../oracleMetricsService');

  fastify.get('/api/metrics/history', async (request, reply) => {
    const { limit = 36 } = request.query || {};
    const parsedLimit = Number.parseInt(limit, 10);
    const safeLimit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 500) : 36;
    try {
      const history = await oracleMetricsService.getMetricsHistory(safeLimit);
      return { success: true, history };
    } catch (err) {
      return reply.status(500).send({ success: false, error: err.message });
    }
  });

  fastify.post('/api/metrics/collect', async (request, reply) => {
    try {
      const record = await oracleMetricsService.collectAndRecordMetrics();
      return { success: true, record };
    } catch (err) {
      return reply.status(500).send({ success: false, error: err.message });
    }
  });

  // Executar comando no Terminal da VM via SSH com SANITIZAÇÃO e AUDITORIA
  fastify.post('/api/servers/exec', {
    config: {
      rateLimit: {
        max: 60,
        timeWindow: '1 minute'
      }
    }
  }, async (request, reply) => {
    const { ip, port, user = 'ubuntu', privateKey, command, serverId } = request.body || {};
    const clientIp = extractClientIp(request);
    const actorEmail = request.user?.email || 'system';

    if (typeof command !== 'string' || !command.trim()) {
      return reply.status(400).send({ success: false, error: 'Comando é obrigatório.' });
    }

    let safePort = 22;
    if (port !== undefined) {
      try {
        safePort = assertSafePort(port);
      } catch (err) {
        return reply.status(err.statusCode || 400).send({ success: false, error: err.message });
      }
    }

    const securityCheck = sanitizeBashCommand(command, { mode: 'interactive' });
    if (!securityCheck.safe) {
      auditService.logEvent({
        user: actorEmail,
        action: 'EXEC_COMMAND_BLOCKED',
        target: serverId || ip || 'unknown',
        ip: clientIp,
        status: 'BLOCKED',
        details: `Bloqueado: ${command.slice(0, 100)} (${securityCheck.error})`
      });
      return reply.status(403).send({
        success: false,
        error: securityCheck.error,
        command
      });
    }

    let targetHost;
    let targetPort;
    let targetUser;
    let sshKey = '';
    let resolvedNode = null;

    if (!isAdminUser(request.user)) {
      const owned = request.userServer;
      if (!owned) {
        return reply.status(403).send({ success: false, error: 'Servidor de usuário não autorizado.' });
      }
      targetHost = owned.ip;
      targetPort = owned.port || 22;
      targetUser = owned.user || 'ubuntu';
      sshKey = (privateKey && String(privateKey).trim()) || userServerService.getDecryptedServerKey(owned.id, request.user.id) || '';
      if (!sshKey) {
        return reply.status(403).send({ success: false, error: 'Chave SSH do servidor não encontrada.' });
      }
    } else {
      const resolved = nodeRegistry.resolveAdminNode({ serverId, ip, port: port !== undefined ? safePort : undefined, user });
      if (!resolved.ok) {
        return reply.status(resolved.status).send({ success: false, error: resolved.error });
      }
      resolvedNode = resolved.node;

      if (resolvedNode) {
        targetHost = resolvedNode.ip;
        targetPort = resolvedNode.port;
        targetUser = (resolvedNode.id === 's23fe-homelab' && nodeRegistry.S23_USERS.has(String(user || '').trim()))
          ? String(user).trim()
          : resolvedNode.user;
        sshKey = nodeRegistry.getNodePrivateKey(resolvedNode) || (privateKey ? String(privateKey).trim() : '');
      } else {
        const cleanIp = typeof ip === 'string' ? ip.trim() : '';
        if (!cleanIp) {
          return reply.status(400).send({ success: false, error: 'IP ou serverId são obrigatórios.' });
        }
        if (!isValidHostOrDomain(cleanIp)) {
          return reply.status(400).send({ success: false, error: 'Endereço IP ou domínio inválido.' });
        }
        targetHost = cleanIp;
        targetPort = safePort;
        targetUser = String(user || 'ubuntu').trim();
        sshKey = (privateKey && String(privateKey).trim()) || '';
      }
    }

    const useLocalSsh = isAdminUser(request.user) && resolvedNode && resolvedNode.id !== 's23fe-homelab' && process.platform === 'linux';

    if (!useLocalSsh && !sshKey) {
      return reply.status(503).send({
        success: false,
        error: 'Chave SSH não configurada para este servidor.'
      });
    }

    try {
      let res;
      if (useLocalSsh) {
        res = await deployService.runRemoteSsh(command, resolvedNode.ip);
      } else {
        res = await execViaSsh2({
          host: targetHost,
          port: targetPort,
          username: targetUser,
          privateKey: sshKey,
          command,
          readyTimeout: 10000,
          commandTimeoutMs: 25000
        });
      }

      const exitCode = typeof res.code === 'number' ? res.code : 0;
      const combinedOutput = [res.stdout, res.stderr].filter(Boolean).join('\n');

      auditService.logEvent({
        user: actorEmail,
        action: 'EXEC_COMMAND',
        target: resolvedNode ? resolvedNode.id : targetHost,
        ip: clientIp,
        status: exitCode === 0 ? 'SUCCESS' : 'FAILED',
        details: command.slice(0, 100)
      });

      return {
        success: exitCode === 0,
        command,
        output: combinedOutput,
        exitCode,
        ...(exitCode !== 0 ? { error: res.stderr || res.stdout || `Código de saída ${exitCode}` } : {})
      };
    } catch (err) {
      auditService.logEvent({
        user: actorEmail,
        action: 'EXEC_COMMAND',
        target: resolvedNode ? resolvedNode.id : targetHost,
        ip: clientIp,
        status: 'FAILED',
        details: err.message
      });
      const statusCode = (err.isTimeout || err.code === 'ETIMEDOUT') ? 504 : 502;
      return reply.status(statusCode).send({
        success: false,
        command,
        error: 'Erro ao executar comando SSH: ' + err.message
      });
    }
  });

  // Liberação segura de Cache da RAM (drop_caches)
  fastify.route({
    method: ['GET', 'POST'],
    url: '/api/servers/drop-caches',
    handler: async (request, reply) => {
      const clientIp = extractClientIp(request);
      const actorEmail = request.user?.email || 'system';
      const serverId = request.body?.serverId || request.query?.serverId;
      const ip = request.body?.ip || request.query?.ip;

      const resolved = nodeRegistry.resolveAdminNode({ serverId, ip }, { allowDefaultOracleProd: true });
      if (!resolved.ok) {
        return reply.code(resolved.status).send({ success: false, error: resolved.error });
      }
      const capCheck = nodeRegistry.assertNodeCapability(resolved.node, 'drop-caches');
      if (!capCheck.ok) {
        return reply.code(capCheck.status).send({ success: false, error: capCheck.error });
      }

      try {
        const res = await deployService.runRemoteSsh('sync && echo 3 | sudo tee /proc/sys/vm/drop_caches && free -m', resolved.node.ip);
        const out = res.stdout || '';
        const memMatch = out.match(/Mem:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
        if (!memMatch) {
          return reply.code(502).send({ success: false, error: 'Falha ao ler memória após drop_caches.' });
        }

        const totalRam = parseInt(memMatch[1], 10);
        const usedRam = parseInt(memMatch[2], 10);
        const freeRam = parseInt(memMatch[3], 10);
        const cacheRam = parseInt(memMatch[5], 10);
        const availRam = parseInt(memMatch[6], 10);
        const ramPct = Math.round((usedRam / (totalRam || 1)) * 100);
        const cachePct = Math.round((cacheRam / (totalRam || 1)) * 100);

        auditService.logEvent({
          user: actorEmail,
          action: 'DROP_CACHES',
          target: resolved.node.id,
          ip: clientIp,
          status: 'SUCCESS',
          details: 'Executado sync && drop_caches'
        });

        return {
          success: true,
          message: 'Cache liberado com sucesso! Memória RAM otimizada.',
          server: {
            ramTotal: String(totalRam),
            ramUsed: String(usedRam),
            ramFree: String(freeRam),
            cacheUsed: String(cacheRam),
            ram: String(ramPct),
            cachePct: String(cachePct),
            ramAvail: String(availRam)
          }
        };
      } catch (err) {
        return reply.code(502).send({ success: false, error: err.message });
      }
    }
  });

  // Servidores Privados Multi-tenant
  fastify.get('/api/user/servers', async (request) => {
    const servers = await userServerService.listUserServers(request.user.id);
    return { success: true, servers };
  });

  fastify.post('/api/user/servers', async (request, reply) => {
    const { name, ip, port, username, user: sshUser, privateKey, provider } = request.body || {};
    const finalUser = username !== undefined ? username : sshUser;
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanIp = typeof ip === 'string' ? ip.trim() : '';
    const cleanUser = typeof finalUser === 'string' ? finalUser.trim() : '';
    const cleanKey = typeof privateKey === 'string' ? privateKey.trim() : '';
    if (!cleanName || !cleanIp || !cleanUser || !cleanKey) {
      return reply.code(400).send({ success: false, error: 'Nome, IP, Usuário e Chave Privada são obrigatórios.' });
    }

    try {
      const res = await userServerService.addServer({
        userId: request.user.id,
        name: cleanName,
        ip: cleanIp,
        port,
        user: cleanUser,
        privateKey: cleanKey,
        provider
      });
      return res;
    } catch (err) {
      return reply.code(err.statusCode || 400).send({ success: false, error: err.message });
    }
  });

  fastify.delete('/api/user/servers/:id', async (request, reply) => {
    const res = await userServerService.deleteUserServer(request.user.id, request.params.id);
    if (!res.deleted) {
      return reply.code(res.statusCode || 404).send({
        success: false,
        deleted: false,
        error: res.error || 'Servidor não encontrado.'
      });
    }
    return res;
  });

  // Telemetria Real em Tempo Real
  fastify.get('/api/system/metrics', async (request, reply) => {
    const cmd = 'free -m; echo "---DF---"; df -m / | tail -n 1; echo "---UPTIME---"; uptime; echo "---CPU---"; top -bn1 | head -n 4';
    let targetLabel = '';
    let res;

    try {
      if (!isAdminUser(request.user)) {
        const owned = request.userServer;
        const key = userServerService.getDecryptedServerKey(owned.id, request.user.id);
        if (!key) {
          return reply.code(403).send({ success: false, error: 'Chave SSH do servidor não encontrada.' });
        }
        targetLabel = owned.ip;
        res = await execViaSsh2({
          host: owned.ip,
          port: owned.port,
          username: owned.user,
          privateKey: key,
          command: cmd,
          readyTimeout: 10000,
          commandTimeoutMs: 15000
        });
      } else {
        const { ip, serverId } = request.query || {};
        const resolved = nodeRegistry.resolveAdminNode({ serverId, ip }, { allowDefaultOracleProd: true });
        if (!resolved.ok) {
          return reply.code(resolved.status).send({ success: false, error: resolved.error });
        }
        if (resolved.node?.id === 's23fe-homelab') {
          return reply.code(400).send({ success: false, error: 'Use /api/servers/s23fe-metrics para métricas do nó s23fe-homelab.' });
        }
        const capCheck = nodeRegistry.assertNodeCapability(resolved.node, 'metrics');
        if (!capCheck.ok) {
          return reply.code(capCheck.status).send({ success: false, error: capCheck.error });
        }
        targetLabel = resolved.node.name;
        res = await deployService.runRemoteSsh(cmd, resolved.node.ip);
      }

      const out = res.stdout || '';
      const memMatch = out.match(/Mem:\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+\s+(\d+)\s+(\d+)/);
      if (!memMatch) {
        return reply.code(502).send({ success: false, error: 'Saída de memória inválida retornada pelo servidor.' });
      }

      const ramTotal = parseInt(memMatch[1], 10);
      const ramUsed = parseInt(memMatch[2], 10);
      const ramFree = parseInt(memMatch[3], 10);
      const cacheUsed = parseInt(memMatch[4], 10);
      const ramPercent = Math.round((ramUsed / (ramTotal || 1)) * 100);

      let diskTotalGB = null;
      let diskUsedGB = null;
      let diskPercent = null;
      const dfPart = out.split('---DF---')[1] || '';
      const dfLine = dfPart.split('---UPTIME---')[0] || '';
      const dfTokens = dfLine.trim().split(/\s+/);
      if (dfTokens.length >= 5) {
        const totalMB = parseInt(dfTokens[1], 10);
        const usedMB = parseInt(dfTokens[2], 10);
        if (Number.isFinite(totalMB) && Number.isFinite(usedMB) && totalMB > 0) {
          diskTotalGB = (totalMB / 1024).toFixed(1);
          diskUsedGB = (usedMB / 1024).toFixed(1);
          diskPercent = parseInt(dfTokens[4].replace('%', ''), 10) || Math.round((usedMB / totalMB) * 100);
        }
      }

      let uptimeStr = null;
      let loadAvg = null;
      const uptimePart = out.split('---UPTIME---')[1] || '';
      const uptimeLine = uptimePart.split('---CPU---')[0] || '';
      const loadMatch = uptimeLine.match(/load average:\s*([0-9.]+)/i);
      if (loadMatch) loadAvg = loadMatch[1];
      const upMatch = uptimeLine.match(/up\s+([^,]+),/i);
      if (upMatch) uptimeStr = upMatch[1].trim();

      let cpuPercent = loadAvg ? Math.min(Math.round(parseFloat(loadAvg) * 50), 95) : null;
      const cpuMatch = out.match(/%?Cpu\(s\):\s*([0-9.]+)\s*us,\s*([0-9.]+)\s*sy/i);
      if (cpuMatch) {
        cpuPercent = Math.max(1, Math.round(parseFloat(cpuMatch[1]) + parseFloat(cpuMatch[2])));
      }

      return {
        success: true,
        host: targetLabel,
        metrics: {
          cpu: cpuPercent !== null ? String(cpuPercent) : null,
          ram: String(ramPercent),
          ramUsed: String(ramUsed),
          ramTotal: String(ramTotal),
          ramFree: String(ramFree),
          cacheUsed: String(cacheUsed),
          cachePct: String(Math.round((cacheUsed / (ramTotal || 1)) * 100)),
          disk: diskPercent !== null ? String(diskPercent) : null,
          diskUsed: diskUsedGB,
          diskTotal: diskTotalGB,
          uptime: uptimeStr,
          loadAverage: loadAvg,
          status: 'Healthy',
          updatedAt: new Date().toISOString()
        }
      };
    } catch (err) {
      return reply.code(err.isTimeout ? 504 : 502).send({
        success: false,
        error: err.message
      });
    }
  });

  // Nginx Hosts
  fastify.get('/api/nginx/hosts', async (request, reply) => {
    if (!isAdminUser(request.user)) {
      return {
        success: true,
        targetIp: request.userServer.ip,
        proxies: []
      };
    }

    const { ip, serverId } = request.query || {};
    const resolved = nodeRegistry.resolveAdminNode({ serverId, ip }, { allowDefaultOracleProd: true });
    if (!resolved.ok) {
      return reply.code(resolved.status).send({ success: false, error: resolved.error, proxies: [] });
    }
    const capCheck = nodeRegistry.assertNodeCapability(resolved.node, 'nginx');
    if (!capCheck.ok) {
      return reply.code(capCheck.status).send({ success: false, error: capCheck.error, proxies: [] });
    }

    if (resolved.node.id === 'oracle-micro-02') {
      return {
        success: true,
        proxies: [
          { domain: '137.131.187.54', forward: 'http://127.0.0.1:80', ssl: 'Nginx Edge Proxy', status: 'Active' }
        ]
      };
    }

    const proxies = [
      { domain: 'cloudops-hub-dun.vercel.app', forward: 'http://127.0.0.1:3005', ssl: "Let's Encrypt (Ativo)", status: 'Online' },
      { domain: 'controle-financeiro-mauve-two.vercel.app', forward: 'http://127.0.0.1:3006', ssl: "Let's Encrypt (Ativo)", status: 'Online' },
      { domain: 'cardapio.botecosivirino.com.br', forward: 'http://127.0.0.1:3002', ssl: "Let's Encrypt (Ativo)", status: 'Online' },
      { domain: 'api.lottus.com.br', forward: 'http://127.0.0.1:3001', ssl: "Let's Encrypt (Ativo)", status: 'Online' },
      { domain: 'ingles.plataforma.com.br', forward: 'http://127.0.0.1:3003', ssl: 'Auto-Renew', status: 'Online' }
    ];
    return { success: true, proxies };
  });

  // Logs do Sistema Operacional
  fastify.get('/api/system/logs', async (request, reply) => {
    const cmd = 'journalctl -n 12 --no-pager -o short-iso 2>/dev/null || dmesg | tail -n 12';
    try {
      let res;
      if (!isAdminUser(request.user)) {
        const owned = request.userServer;
        const key = userServerService.getDecryptedServerKey(owned.id, request.user.id);
        if (!key) {
          return reply.code(403).send({ success: false, error: 'Chave SSH do servidor não encontrada.', logs: [] });
        }
        res = await execViaSsh2({
          host: owned.ip,
          port: owned.port,
          username: owned.user,
          privateKey: key,
          command: cmd,
          readyTimeout: 10000,
          commandTimeoutMs: 15000
        });
      } else {
        const { ip, serverId } = request.query || {};
        const resolved = nodeRegistry.resolveAdminNode({ serverId, ip }, { allowDefaultOracleProd: true });
        if (!resolved.ok) {
          return reply.code(resolved.status).send({ success: false, error: resolved.error, logs: [] });
        }
        const capCheck = nodeRegistry.assertNodeCapability(resolved.node, 'logs');
        if (!capCheck.ok) {
          return reply.code(capCheck.status).send({ success: false, error: capCheck.error, logs: [] });
        }
        res = await deployService.runRemoteSsh(cmd, resolved.node.ip);
      }

      const rawLines = (res.stdout || '').split('\n').filter(Boolean);
      const parsedLogs = rawLines.map((line) => {
        const parts = line.split(' ');
        const time = parts[0] ? parts[0].slice(11, 19) : new Date().toLocaleTimeString('pt-BR');
        const text = line.length > 30 ? line.slice(25) : line;
        return [time, 'info', text];
      });

      return {
        success: true,
        logs: parsedLogs
      };
    } catch (err) {
      return reply.code(err.isTimeout ? 504 : 502).send({ success: false, error: err.message, logs: [] });
    }
  });
}

module.exports = serverRoutes;
