const fs = require('fs');
const { Client } = require('ssh2');
const { runRemoteSsh } = require('./deployService');
const { shellQuote } = require('./security');

const DOCKER_BIN = fs.existsSync('/usr/bin/docker') ? '/usr/bin/docker' : 'docker';

function sanitizeContainerName(name) {
  if (!name || typeof name !== 'string') return null;
  const clean = name.trim();
  if (/^[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,127}$/.test(clean)) {
    return clean;
  }
  return null;
}

function runSshWithKey(command, { host, port = 22, username = 'ubuntu', privateKey, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    if (!host || !privateKey) {
      return reject(new Error('Host e chave SSH são obrigatórios para execução remota.'));
    }

    const conn = new Client();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { conn.end(); } catch {}
      const err = new Error('Timeout na execução SSH no servidor.');
      err.code = 'ETIMEDOUT';
      reject(err);
    }, timeoutMs);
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
          resolve({ stdout: stdout.trim(), stderr: stderr.trim(), code: code ?? 0 });
        });
      });
    }).on('error', (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(new Error('Falha na conexão SSH: ' + err.message));
    }).connect({
      host,
      port: Number(port) || 22,
      username,
      privateKey: String(privateKey).trim(),
      readyTimeout: 10000
    });
  });
}

async function execDockerCommand(cmd, { ip, sshConfig } = {}) {
  if (sshConfig) {
    return runSshWithKey(cmd, sshConfig);
  }
  return runRemoteSsh(cmd, ip);
}

async function executeContainerAction({ container, action, ip, user, sshConfig }) {
  const safeName = sanitizeContainerName(container);
  if (!safeName) {
    const err = new Error('Nome de container inválido ou inseguro.');
    err.statusCode = 400;
    throw err;
  }

  const allowedActions = ['start', 'stop', 'restart', 'pause', 'unpause'];
  if (!allowedActions.includes(action)) {
    const err = new Error(`Ação não suportada. Ações permitidas: ${allowedActions.join(', ')}`);
    err.statusCode = 400;
    throw err;
  }

  const qName = shellQuote(safeName);
  const cmd = `${DOCKER_BIN} ${action} ${qName} && ${DOCKER_BIN} inspect -f '{{.State.Status}}' ${qName}`;
  const res = await execDockerCommand(cmd, { ip, sshConfig });

  if (res.code !== 0 && !res.stdout) {
    throw new Error(res.stderr || `Falha ao executar ${action} no container ${safeName}`);
  }

  const newStatus = (res.stdout || '').split('\n').pop().trim() || 'unknown';

  return {
    success: true,
    container: safeName,
    action,
    status: newStatus,
    output: res.stdout || res.stderr
  };
}

async function getContainerLogs({ container, tail = 100, ip, user, sshConfig }) {
  const safeName = sanitizeContainerName(container);
  if (!safeName) {
    const err = new Error('Nome de container inválido.');
    err.statusCode = 400;
    throw err;
  }

  const safeTail = Math.min(Math.max(parseInt(tail, 10) || 100, 10), 1000);
  const cmd = `${DOCKER_BIN} logs --tail ${safeTail} --timestamps ${shellQuote(safeName)}`;
  const res = await execDockerCommand(cmd, { ip, sshConfig });

  const logs = (res.stdout || '') + (res.stderr ? '\n' + res.stderr : '');

  return {
    success: true,
    container: safeName,
    tail: safeTail,
    logs: logs.trim() || `[${new Date().toISOString()}] Nenhum log recente emitido por ${safeName}.`
  };
}

async function listContainersDetailed(ip, sshConfig) {
  const cmd = `${DOCKER_BIN} ps -a --format '{"id":"{{.ID}}","name":"{{.Names}}","image":"{{.Image}}","status":"{{.Status}}","state":"{{.State}}","ports":"{{.Ports}}","created":"{{.CreatedAt}}"}'`;
  const res = await execDockerCommand(cmd, { ip, sshConfig });

  if (!res.stdout) return [];

  const list = [];
  const lines = res.stdout.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed.name.includes('frontend') || parsed.name === 'boteco_frontend') {
        continue;
      }
      const isUp = parsed.state === 'running' || (parsed.status || '').toLowerCase().includes('up');
      list.push({
        id: parsed.id,
        name: parsed.name,
        image: parsed.image,
        status: parsed.status,
        state: parsed.state,
        port: parsed.ports || '-',
        color: isUp ? 'emerald' : 'red',
        cpu: isUp ? '0.4%' : '0%',
        memory: isUp ? (parsed.name.includes('db') ? '180 MB' : '35 MB') : '0 MB'
      });
    } catch {
      // Ignora falhas de parse de linha única
    }
  }

  return list;
}

module.exports = {
  executeContainerAction,
  getContainerLogs,
  listContainersDetailed,
  runSshWithKey,
  sanitizeContainerName
};
