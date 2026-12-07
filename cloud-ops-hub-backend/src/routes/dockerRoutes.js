/**
 * dockerRoutes.js — Rotas e WebSockets para Gerenciamento de Containers Docker e Terminal
 */

const dockerService = require('../dockerService');
const deployService = require('../deployService');
const userServerService = require('../userServerService');
const auditService = require('../auditService');
const nodeRegistry = require('../nodeRegistry');
const { extractClientIp, sanitizeBashCommand, shellQuote } = require('../security');
const { Client } = require('ssh2');

function isAdminUser(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'master'));
}

async function dockerRoutes(fastify, options) {
  // Ações de Ciclo de Vida do Docker (start, stop, restart, pause, unpause)
  fastify.post('/api/docker/action', async (request, reply) => {
    const { container, action, ip, serverId } = request.body || {};
    const clientIp = extractClientIp(request);
    const actorEmail = request.user?.email || 'system';

    if (!container || !action) {
      return reply.code(400).send({ success: false, error: 'Parâmetros "container" e "action" são obrigatórios.' });
    }

    const resolved = nodeRegistry.resolveAdminNode({ serverId, ip }, { allowDefaultOracleProd: true });
    if (!resolved.ok) {
      return reply.code(resolved.status).send({ success: false, error: resolved.error });
    }
    const capCheck = nodeRegistry.assertNodeCapability(resolved.node, 'docker');
    if (!capCheck.ok) {
      return reply.code(capCheck.status).send({ success: false, error: capCheck.error });
    }

    try {
      const result = await dockerService.executeContainerAction({
        container,
        action,
        ip: resolved.node.ip
      });

      auditService.logEvent({
        user: actorEmail,
        action: `DOCKER_${String(action).toUpperCase()}`,
        target: `${resolved.node.id}:${container}`,
        ip: clientIp,
        status: 'SUCCESS',
        details: `Ação ${action} executada com sucesso`
      });

      return result;
    } catch (err) {
      auditService.logEvent({
        user: actorEmail,
        action: `DOCKER_${String(action).toUpperCase()}`,
        target: `${resolved.node.id}:${container}`,
        ip: clientIp,
        status: 'FAILED',
        details: err.message
      });
      return reply.code(err.statusCode || 500).send({ success: false, error: err.message });
    }
  });

  // Obter logs pontuais do container via HTTP
  fastify.get('/api/docker/logs/:container', async (request, reply) => {
    const { container } = request.params;
    const { tail, ip, serverId } = request.query || {};

    try {
      if (!isAdminUser(request.user)) {
        const owned = request.userServer;
        const key = userServerService.getDecryptedServerKey(owned.id, request.user.id);
        if (!key) {
          return reply.code(403).send({ success: false, error: 'Chave SSH do servidor não encontrada.' });
        }
        return await dockerService.getContainerLogs({
          container,
          tail,
          sshConfig: { host: owned.ip, port: owned.port, username: owned.user, privateKey: key }
        });
      }

      const resolved = nodeRegistry.resolveAdminNode({ serverId, ip }, { allowDefaultOracleProd: true });
      if (!resolved.ok) {
        return reply.code(resolved.status).send({ success: false, error: resolved.error });
      }
      const capCheck = nodeRegistry.assertNodeCapability(resolved.node, 'docker');
      if (!capCheck.ok) {
        return reply.code(capCheck.status).send({ success: false, error: capCheck.error });
      }

      return await dockerService.getContainerLogs({ container, tail, ip: resolved.node.ip });
    } catch (err) {
      return reply.code(err.statusCode || 500).send({ success: false, error: err.message });
    }
  });

  // Listagem detalhada de containers
  fastify.get('/api/docker/containers', async (request, reply) => {
    const { ip, serverId } = request.query || {};
    try {
      if (!isAdminUser(request.user)) {
        const owned = request.userServer;
        const key = userServerService.getDecryptedServerKey(owned.id, request.user.id);
        if (!key) {
          return reply.code(403).send({ success: false, error: 'Chave SSH do servidor não encontrada.' });
        }
        const containers = await dockerService.listContainersDetailed(owned.ip, {
          host: owned.ip,
          port: owned.port,
          username: owned.user,
          privateKey: key
        });
        return { success: true, containers };
      }

      const resolved = nodeRegistry.resolveAdminNode({ serverId, ip }, { allowDefaultOracleProd: true });
      if (!resolved.ok) {
        return reply.code(resolved.status).send({ success: false, error: resolved.error });
      }
      const capCheck = nodeRegistry.assertNodeCapability(resolved.node, 'docker');
      if (!capCheck.ok) {
        return reply.code(capCheck.status).send({ success: false, error: capCheck.error });
      }

      const containers = await dockerService.listContainersDetailed(resolved.node.ip);
      return { success: true, containers };
    } catch (err) {
      return reply.code(err.statusCode || 500).send({ success: false, error: err.message });
    }
  });

  // Rotação de logs do Docker
  fastify.post('/api/docker/optimize-logs', async (request, reply) => {
    const { ip, serverId } = request.body || {};
    const clientIp = extractClientIp(request);
    const actorEmail = request.user?.email || 'system';

    const resolved = nodeRegistry.resolveAdminNode({ serverId, ip }, { allowDefaultOracleProd: true });
    if (!resolved.ok) {
      return reply.code(resolved.status).send({ success: false, ok: false, error: resolved.error });
    }
    const capCheck = nodeRegistry.assertNodeCapability(resolved.node, 'docker');
    if (!capCheck.ok) {
      return reply.code(capCheck.status).send({ success: false, ok: false, error: capCheck.error });
    }

    try {
      const daemonConfig = {
        'log-driver': 'json-file',
        'log-opts': {
          'max-size': '10m',
          'max-file': '3'
        }
      };
      const b64 = Buffer.from(JSON.stringify(daemonConfig, null, 2), 'utf8').toString('base64');
      const cmd = `printf '%s' ${shellQuote(b64)} | base64 -d | sudo tee /etc/docker/daemon.json >/dev/null && sudo systemctl reload docker`;
      await deployService.runRemoteSsh(cmd, resolved.node.ip);

      auditService.logEvent({
        user: actorEmail,
        action: 'DOCKER_OPTIMIZE_LOGS',
        target: resolved.node.id,
        ip: clientIp,
        status: 'SUCCESS',
        details: 'Rotação de logs Docker aplicada (10MB x 3)'
      });

      return {
        success: true,
        ok: true,
        message: 'Rotação de logs configurada (10MB x 3 arquivos) e Docker recarregado com sucesso!'
      };
    } catch (err) {
      return reply.code(500).send({ success: false, ok: false, error: err.message });
    }
  });

  // =========================================================================
  // WEBSOCKET: STREAMING DE LOGS DO CONTAINER EM TEMPO REAL
  // =========================================================================
  fastify.get('/ws/docker/logs/:container', { websocket: true }, (connection, req) => {
    const { container } = req.params;
    const socket = connection.socket || connection;

    if (!isAdminUser(req.user)) {
      socket.send(JSON.stringify({ type: 'error', data: 'Permissão insuficiente.' }));
      socket.close(4403, 'Forbidden');
      return;
    }

    if (!container || !/^[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,127}$/.test(container)) {
      socket.send(JSON.stringify({ type: 'error', data: 'Nome de container inválido' }));
      socket.close();
      return;
    }

    const urlObj = new URL(req.url, 'http://localhost');
    const ip = urlObj.searchParams.get('ip') || undefined;
    const serverId = urlObj.searchParams.get('serverId') || undefined;

    const resolved = nodeRegistry.resolveAdminNode({ serverId, ip }, { allowDefaultOracleProd: true });
    if (!resolved.ok) {
      socket.send(JSON.stringify({ type: 'error', data: resolved.error }));
      socket.close();
      return;
    }
    const capCheck = nodeRegistry.assertNodeCapability(resolved.node, 'docker-logs-ws');
    if (!capCheck.ok) {
      socket.send(JSON.stringify({ type: 'error', data: capCheck.error }));
      socket.close();
      return;
    }

    const privateKey = nodeRegistry.getNodePrivateKey(resolved.node);
    if (!privateKey) {
      socket.send(JSON.stringify({ type: 'error', data: 'Chave SSH não configurada para este nó.' }));
      socket.close();
      return;
    }

    socket.send(JSON.stringify({ type: 'info', data: `[WebSocket] Conectado ao stream de logs do container: ${container} (${resolved.node.name})` }));

    let activeStream = null;
    let conn = null;

    try {
      conn = new Client();
      conn.on('ready', () => {
        conn.exec(`docker logs -f --tail 50 --timestamps ${shellQuote(container)}`, (err, stream) => {
          if (err) {
            socket.send(JSON.stringify({ type: 'error', data: err.message }));
            socket.close();
            conn.end();
            return;
          }
          activeStream = stream;

          stream.on('data', (data) => {
            if (socket.readyState === 1) {
              socket.send(JSON.stringify({ type: 'log', data: data.toString() }));
            }
          });

          stream.stderr.on('data', (data) => {
            if (socket.readyState === 1) {
              socket.send(JSON.stringify({ type: 'log', data: data.toString() }));
            }
          });

          stream.on('close', () => {
            if (socket.readyState === 1) {
              socket.send(JSON.stringify({ type: 'close', data: 'Stream de logs finalizado pelo servidor' }));
            }
            conn.end();
          });
        });
      });

      conn.on('error', (err) => {
        if (socket.readyState === 1) {
          socket.send(JSON.stringify({ type: 'error', data: 'Falha na conexão SSH para stream: ' + err.message }));
          socket.close();
        }
      });

      conn.connect({
        host: resolved.node.ip,
        port: resolved.node.port,
        username: resolved.node.user,
        privateKey: privateKey.trim(),
        readyTimeout: 10000
      });
    } catch (e) {
      socket.send(JSON.stringify({ type: 'error', data: e.message }));
      socket.close();
    }

    socket.on('close', () => {
      if (activeStream) activeStream.destroy();
      if (conn) conn.end();
    });
  });

  // =========================================================================
  // WEBSOCKET: TERMINAL INTERATIVO BIDIRECIONAL
  // =========================================================================
  fastify.get('/ws/terminal', { websocket: true }, (connection, req) => {
    const socket = connection.socket || connection;
    const clientIp = extractClientIp(req);
    const actorEmail = req.user?.email || 'system';

    if (!isAdminUser(req.user)) {
      socket.send(JSON.stringify({ type: 'error', data: 'Permissão insuficiente.' }));
      socket.close(4403, 'Forbidden');
      return;
    }

    const urlObj = new URL(req.url, 'http://localhost');
    const ip = urlObj.searchParams.get('ip') || undefined;
    const serverId = urlObj.searchParams.get('serverId') || undefined;
    const port = urlObj.searchParams.get('port') || undefined;
    const sshUserParam = urlObj.searchParams.get('user') || undefined;

    const resolved = nodeRegistry.resolveAdminNode(
      { serverId, ip, port, user: sshUserParam },
      { allowDefaultOracleProd: true }
    );
    if (!resolved.ok) {
      socket.send(JSON.stringify({ type: 'error', data: resolved.error }));
      socket.close();
      return;
    }
    const capCheck = nodeRegistry.assertNodeCapability(resolved.node, 'terminal-ws');
    if (!capCheck.ok) {
      socket.send(JSON.stringify({ type: 'error', data: capCheck.error }));
      socket.close();
      return;
    }

    const privateKey = nodeRegistry.getNodePrivateKey(resolved.node);
    if (!privateKey) {
      socket.send(JSON.stringify({ type: 'error', data: `Chave SSH não configurada para o nó ${resolved.node.id}.` }));
      socket.close();
      return;
    }

    const targetUser = (resolved.node.id === 's23fe-homelab' && nodeRegistry.S23_USERS.has(String(sshUserParam || '').trim()))
      ? String(sshUserParam).trim()
      : resolved.node.user;

    auditService.logEvent({
      user: actorEmail,
      action: 'TERMINAL_WS_OPEN',
      target: resolved.node.id,
      ip: clientIp,
      status: 'SUCCESS',
      details: `Sessão SSH WebSocket aberta (${resolved.node.ip}:${resolved.node.port})`
    });

    socket.send(JSON.stringify({ type: 'info', data: `Conectado ao Terminal Web Interativo SSH (${resolved.node.name})` }));

    let shellStream = null;
    let conn = null;
    let lineBuffer = '';

    function handleBufferedText(text) {
      const str = String(text || '');
      // Verifica rapidamente linhas completas enviadas num único frame
      let idx = 0;
      while (idx < str.length) {
        const ch = str[idx];
        if (ch === '\r' || ch === '\n') {
          const check = sanitizeBashCommand(lineBuffer, { mode: 'interactive' });
          if (!check.safe) {
            auditService.logEvent({
              user: actorEmail,
              action: 'TERMINAL_WS_BLOCKED',
              target: resolved.node.id,
              ip: clientIp,
              status: 'BLOCKED',
              details: `Bloqueado no WS terminal: ${lineBuffer.slice(0, 100)}`
            });
            lineBuffer = '';
            if (shellStream) shellStream.write('\x15');
            if (socket.readyState === 1) {
              socket.send(JSON.stringify({ type: 'error', data: check.error }));
            }
            return;
          }
          if (lineBuffer.trim()) {
            auditService.logEvent({
              user: actorEmail,
              action: 'TERMINAL_WS_COMMAND',
              target: resolved.node.id,
              ip: clientIp,
              status: 'SUCCESS',
              details: lineBuffer.slice(0, 100)
            });
          }
          lineBuffer = '';
          if (shellStream) shellStream.write(ch);
        } else if (ch === '\x7f' || ch === '\b') {
          lineBuffer = lineBuffer.slice(0, -1);
          if (shellStream) shellStream.write(ch);
        } else if (ch === '\x03' || ch === '\x15') {
          lineBuffer = '';
          if (shellStream) shellStream.write(ch);
        } else {
          if (lineBuffer.length < 4096) {
            lineBuffer += ch;
          }
          // Se o frame contém \r or \n mais à frente, só encaminha após validar a linha inteira!
          const rest = str.slice(idx);
          const hasNewlineAhead = rest.includes('\r') || rest.includes('\n');
          if (!hasNewlineAhead && shellStream) {
            shellStream.write(ch);
          } else if (hasNewlineAhead) {
            // Se houver quebra de linha neste mesmo frame, validamos quando o loop chegar ao \r/\n
            // e só escrevemos a linha se for segura!
            const nlPos = Math.min(
              rest.includes('\r') ? rest.indexOf('\r') : Infinity,
              rest.includes('\n') ? rest.indexOf('\n') : Infinity
            );
            const segment = rest.slice(1, nlPos);
            const fullLine = (lineBuffer + segment).slice(0, 4096);
            const check = sanitizeBashCommand(fullLine, { mode: 'interactive' });
            if (!check.safe) {
              auditService.logEvent({
                user: actorEmail,
                action: 'TERMINAL_WS_BLOCKED',
                target: resolved.node.id,
                ip: clientIp,
                status: 'BLOCKED',
                details: `Bloqueado no WS terminal: ${fullLine.slice(0, 100)}`
              });
              lineBuffer = '';
              if (shellStream) shellStream.write('\x15');
              if (socket.readyState === 1) {
                socket.send(JSON.stringify({ type: 'error', data: check.error }));
              }
              return;
            }
            if (shellStream) shellStream.write(ch);
          }
        }
        idx++;
      }
    }

    try {
      conn = new Client();
      conn.on('ready', () => {
        conn.shell({ term: 'xterm-color' }, (err, stream) => {
          if (err) {
            socket.send(JSON.stringify({ type: 'error', data: err.message }));
            socket.close();
            conn.end();
            return;
          }
          shellStream = stream;

          stream.on('data', (chunk) => {
            if (socket.readyState === 1) {
              socket.send(JSON.stringify({ type: 'output', data: chunk.toString() }));
            }
          });

          stream.on('close', () => {
            if (socket.readyState === 1) {
              socket.send(JSON.stringify({ type: 'close', data: 'Sessão de shell encerrada' }));
            }
            conn.end();
          });
        });
      });

      conn.on('error', (err) => {
        if (socket.readyState === 1) {
          socket.send(JSON.stringify({ type: 'error', data: 'Falha SSH no terminal: ' + err.message }));
          socket.close();
        }
      });

      conn.connect({
        host: resolved.node.ip,
        port: resolved.node.port,
        username: targetUser,
        privateKey: privateKey.trim(),
        readyTimeout: 10000
      });
    } catch (e) {
      socket.send(JSON.stringify({ type: 'error', data: e.message }));
      socket.close();
    }

    socket.on('message', (message) => {
      const raw = message.toString();
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.command === 'string') {
          const check = sanitizeBashCommand(parsed.command, { mode: 'interactive' });
          if (!check.safe) {
            auditService.logEvent({
              user: actorEmail,
              action: 'TERMINAL_WS_BLOCKED',
              target: resolved.node.id,
              ip: clientIp,
              status: 'BLOCKED',
              details: `Bloqueado no WS terminal: ${parsed.command.slice(0, 100)}`
            });
            socket.send(JSON.stringify({ type: 'error', data: check.error }));
            return;
          }
          auditService.logEvent({
            user: actorEmail,
            action: 'TERMINAL_WS_COMMAND',
            target: resolved.node.id,
            ip: clientIp,
            status: 'SUCCESS',
            details: parsed.command.slice(0, 100)
          });
          if (shellStream) shellStream.write(parsed.command + '\n');
          return;
        }
        if (parsed && typeof parsed.input === 'string') {
          handleBufferedText(parsed.input);
          return;
        }
      } catch {
        handleBufferedText(raw);
      }
    });

    socket.on('close', () => {
      auditService.logEvent({
        user: actorEmail,
        action: 'TERMINAL_WS_CLOSE',
        target: resolved.node.id,
        ip: clientIp,
        status: 'SUCCESS',
        details: 'Sessão SSH WebSocket encerrada'
      });
      if (shellStream) shellStream.end();
      if (conn) conn.end();
    });
  });
}

module.exports = dockerRoutes;
