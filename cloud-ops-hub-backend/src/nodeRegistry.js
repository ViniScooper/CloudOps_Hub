/**
 * nodeRegistry.js — Registro Canônico de Nós Gerenciados e Isolamento de Capacidades
 *
 * Resolve o conflito de 127.0.0.1 (host oracle-prod vs túnel SSH reverso s23fe-homelab :18022)
 * garantindo que ações incompatíveis nunca vazem entre nós.
 */

const fs = require('fs');
const { isLoopbackHost, normalizeHost } = require('./security');

const S23_USERS = new Set(['u0_a719', 'u0_a720']);

const NODE_REGISTRY = Object.freeze({
  'oracle-prod': Object.freeze({
    id: 'oracle-prod',
    aliases: ['srv-bytedata', 'instance-bytedata'],
    name: 'instance-bytedata',
    ip: '137.131.185.243',
    port: 22,
    user: 'ubuntu',
    region: 'sa-saopaulo-1 (GRU)',
    provider: 'Oracle Cloud (Always Free)',
    type: 'AMD EPYC (2 vCPUs)',
    ramTotal: '956',
    ramUsed: '437',
    ram: '45',
    diskTotal: '45',
    diskUsed: '15',
    disk: '33',
    cpu: '10%',
    containersCount: 5,
    services: ['boteco_backend', 'boteco_db (MySQL 8.0)', 'boteco_tunnel', 'nginx-manager'],
    keyEnv: 'VM_SSH_KEY_PATH',
    defaultKeyPath: '/home/ubuntu/.ssh/id_rsa',
    capabilities: Object.freeze([
      'exec', 'docker', 'nginx', 'mysql', 'cloudflare', 'deploy', 'env',
      'logs', 'metrics', 'security', 'drop-caches', 'migration', 'storage',
      'terminal-ws', 'docker-logs-ws'
    ])
  }),
  'oracle-micro-02': Object.freeze({
    id: 'oracle-micro-02',
    aliases: ['srv-micro02', 'cloudops-micro-02'],
    name: 'cloudops-micro-02',
    ip: '137.131.187.54',
    port: 22,
    user: 'ubuntu',
    region: 'sa-saopaulo-1 (GRU)',
    provider: 'Oracle Cloud (Always Free)',
    type: 'VM.Standard.E2.1.Micro',
    ramTotal: '956',
    ramUsed: '311',
    ram: '32',
    diskTotal: '50',
    diskUsed: '6',
    disk: '12',
    cpu: '2%',
    containersCount: 1,
    services: ['nginx-proxy', 'CloudOps Hub API Gateway', 'auto_apply_bot'],
    keyEnv: 'VM_SSH_KEY_PATH',
    defaultKeyPath: '/home/ubuntu/.ssh/id_rsa',
    capabilities: Object.freeze([
      'exec', 'docker', 'nginx', 'logs', 'metrics', 'security',
      'drop-caches', 'bots', 'terminal-ws', 'docker-logs-ws'
    ])
  }),
  's23fe-homelab': Object.freeze({
    id: 's23fe-homelab',
    aliases: [],
    name: 'Galaxy S23 FE (Ubuntu)',
    ip: '127.0.0.1',
    port: 18022,
    httpTunnelPort: 18080,
    user: 'u0_a719',
    allowedUsers: Object.freeze(['u0_a719', 'u0_a720']),
    region: 'Recife · Túnel Fixo (:18022)',
    provider: 'Edge Homelab (Reverse SSH)',
    type: 'ARM64 aarch64 (Ubuntu 26.04)',
    services: ['ssh-reverse-tunnel (:18022)', 'ubuntu-proot-homelab (:18080)'],
    keyEnv: 'S23_SSH_KEY_PATH',
    defaultKeyPath: '/home/ubuntu/.ssh/id_ed25519_s23fe',
    capabilities: Object.freeze(['exec', 's23fe-metrics', 'terminal-ws'])
  })
});

const ALIAS_TO_NODE_ID = new Map();
for (const node of Object.values(NODE_REGISTRY)) {
  ALIAS_TO_NODE_ID.set(node.id, node.id);
  for (const alias of node.aliases) {
    ALIAS_TO_NODE_ID.set(alias.toLowerCase(), node.id);
  }
}

function getNodeById(idOrAlias) {
  if (!idOrAlias || typeof idOrAlias !== 'string') return null;
  const key = idOrAlias.trim().toLowerCase();
  const canonical = ALIAS_TO_NODE_ID.get(key);
  return canonical ? NODE_REGISTRY[canonical] : null;
}

function isS23Indicator({ serverId, port, user } = {}) {
  if (serverId && String(serverId).trim().toLowerCase() === 's23fe-homelab') return true;
  const numPort = Number(port);
  if (numPort === 18022 || numPort === 18080) return true;
  if (user && S23_USERS.has(String(user).trim().toLowerCase())) return true;
  return false;
}

function isBuiltInTarget({ serverId, ip, port, user } = {}) {
  if (getNodeById(serverId)) return true;
  if (isS23Indicator({ serverId, port, user })) return true;
  const normIp = normalizeHost(ip);
  if (!normIp) return false;
  if (normIp === '137.131.185.243' || normIp === '137.131.187.54') return true;
  if (process.env.VM_HOST && normIp === normalizeHost(process.env.VM_HOST)) return true;
  return false;
}

function resolveAdminNode({ serverId, ip, port, user } = {}, { allowDefaultOracleProd = false } = {}) {
  const cleanId = typeof serverId === 'string' ? serverId.trim() : '';
  const cleanIp = typeof ip === 'string' ? ip.trim() : '';
  const normIp = normalizeHost(cleanIp);

  if (cleanId) {
    const node = getNodeById(cleanId);
    if (node) {
      if (node.id === 's23fe-homelab' && (normIp === '137.131.185.243' || normIp === '137.131.187.54')) {
        return { ok: false, status: 400, error: 'Conflito entre serverId s23fe-homelab e IP Oracle.' };
      }
      if ((node.id === 'oracle-prod' || node.id === 'oracle-micro-02') && (isS23Indicator({ port, user }) || isLoopbackHost(cleanIp))) {
        return { ok: false, status: 400, error: 'Conflito entre serverId Oracle e endereço/porta do túnel S23 FE.' };
      }
      if (node.id === 'oracle-prod' && normIp === '137.131.187.54') {
        return { ok: false, status: 400, error: 'Conflito entre serverId oracle-prod e IP da VM oracle-micro-02.' };
      }
      if (node.id === 'oracle-micro-02' && normIp === '137.131.185.243') {
        return { ok: false, status: 400, error: 'Conflito entre serverId oracle-micro-02 e IP da VM oracle-prod.' };
      }
      return { ok: true, node };
    }
    return { ok: true, node: null, customServerId: cleanId };
  }

  if (isS23Indicator({ port, user })) {
    if (normIp === '137.131.185.243' || normIp === '137.131.187.54') {
      return { ok: false, status: 400, error: 'Conflito entre porta/usuário S23 FE e IP Oracle.' };
    }
    return { ok: true, node: NODE_REGISTRY['s23fe-homelab'] };
  }

  if (normIp === '137.131.185.243') {
    return { ok: true, node: NODE_REGISTRY['oracle-prod'] };
  }
  if (normIp === '137.131.187.54') {
    return { ok: true, node: NODE_REGISTRY['oracle-micro-02'] };
  }

  if (cleanIp && isLoopbackHost(cleanIp)) {
    return {
      ok: false,
      status: 400,
      error: 'Endereço 127.0.0.1/localhost ambíguo: informe serverId explícito (oracle-prod ou s23fe-homelab).'
    };
  }

  if (!cleanIp && allowDefaultOracleProd) {
    return { ok: true, node: NODE_REGISTRY['oracle-prod'] };
  }

  return { ok: true, node: null };
}

function assertNodeCapability(node, capability) {
  if (!node) {
    return { ok: false, status: 400, error: 'Nó de destino inválido ou não resolvido.' };
  }
  if (!node.capabilities.includes(capability)) {
    return {
      ok: false,
      status: 400,
      error: `Operação '${capability}' não suportada no nó '${node.id}' (${node.name}).`
    };
  }
  return { ok: true };
}

function getNodePrivateKey(node) {
  if (!node) return '';

  if (node.id === 's23fe-homelab') {
    const envPath = process.env.S23_SSH_KEY_PATH || '';
    if (envPath && fs.existsSync(envPath)) {
      return fs.readFileSync(envPath, 'utf8');
    }
    if (process.platform === 'linux' && fs.existsSync(node.defaultKeyPath)) {
      return fs.readFileSync(node.defaultKeyPath, 'utf8');
    }
    if (process.env.S23_SSH_KEY) {
      return process.env.S23_SSH_KEY;
    }
    return '';
  }

  const vmKeyPath = process.env.VM_SSH_KEY_PATH || '';
  if (vmKeyPath && fs.existsSync(vmKeyPath)) {
    return fs.readFileSync(vmKeyPath, 'utf8');
  }
  if (process.platform === 'linux' && fs.existsSync(node.defaultKeyPath)) {
    return fs.readFileSync(node.defaultKeyPath, 'utf8');
  }
  if (process.env.VM_SSH_KEY) {
    return process.env.VM_SSH_KEY;
  }
  return '';
}

function toPublicNodeSummary(node) {
  if (!node) return null;
  return {
    id: node.id,
    name: node.name,
    ip: node.ip,
    port: node.port,
    ...(node.httpTunnelPort ? { httpTunnelPort: node.httpTunnelPort } : {}),
    user: node.user,
    provider: node.provider,
    region: node.region,
    type: node.type,
    capabilities: [...node.capabilities],
    status: 'Healthy',
    ...(node.ramTotal ? {
      ramTotal: node.ramTotal,
      ramUsed: node.ramUsed,
      ram: node.ram,
      diskTotal: node.diskTotal,
      diskUsed: node.diskUsed,
      disk: node.disk,
      cpu: node.cpu,
      containersCount: node.containersCount
    } : {}),
    services: node.services ? [...node.services] : []
  };
}

module.exports = {
  NODE_REGISTRY,
  ALIAS_TO_NODE_ID,
  S23_USERS,
  getNodeById,
  isS23Indicator,
  isBuiltInTarget,
  resolveAdminNode,
  assertNodeCapability,
  getNodePrivateKey,
  toPublicNodeSummary
};
