/**
 * authGuard.js — Guarda global de autenticação e autorização (deny-by-default)
 *
 * Regras:
 *  1. Só são públicas: health, login e solicitação de acesso (e preflight OPTIONS).
 *  2. Todo o resto exige JWT válido (header Authorization: Bearer ... ou ?token= nas rotas /ws/).
 *  3. Por padrão, uma rota é ADMIN-ONLY. Usuários comuns só acessam uma lista curta e explícita.
 *  4. Usuários comuns NUNCA podem mirar a infraestrutura master (oracle-prod, oracle-micro-02, s23fe-homelab,
 *     loopback, RFC1918, IMDS, ou domínios que resolvam para eles) e só operam em serverId próprio.
 */
const authService = require('./authService');
const auditService = require('./auditService');
const userServerService = require('./userServerService');
const nodeRegistry = require('./nodeRegistry');
const { extractClientIp, isBlockedTargetHost, normalizeHost } = require('./security');

const PUBLIC_ROUTES = new Set([
  'GET /api/health',
  'POST /api/auth/login',
  'POST /api/auth/request-access'
]);

const USER_ROUTES = [
  { method: 'GET', path: '/api/auth/me' },
  { method: 'POST', path: '/api/auth/change-password' },
  { method: 'GET', path: '/api/user/servers' },
  { method: 'POST', path: '/api/user/servers' },
  { method: 'DELETE', prefix: '/api/user/servers/' },
  { method: 'POST', path: '/api/telemetry/log' },
  { method: 'GET', path: '/api/servers/overview' }
];

const USER_SCOPED_ROUTES = [
  { method: 'POST', path: '/api/servers/connect' },
  { method: 'POST', path: '/api/servers/exec' },
  { method: 'GET', path: '/api/docker/containers' },
  { method: 'GET', prefix: '/api/docker/logs/' },
  { method: 'GET', path: '/api/system/metrics' },
  { method: 'GET', path: '/api/system/logs' },
  { method: 'GET', path: '/api/nginx/hosts' },
  { method: 'GET', path: '/api/network/pings' }
];

function matches(rule, method, path) {
  if (rule.method !== method) return false;
  if (rule.path) return rule.path === path;
  return path.startsWith(rule.prefix);
}

function getTargetIp(request) {
  const raw = (request.query && request.query.ip) || (request.body && request.body.ip) || '';
  return String(raw).trim();
}

function getTargetServerId(request) {
  const raw = (request.query && request.query.serverId) || (request.body && request.body.serverId) || '';
  return String(raw).trim();
}

function getTargetPort(request) {
  return (request.query && request.query.port) || (request.body && request.body.port) || undefined;
}

function getTargetSshUser(request) {
  return (request.query && request.query.user) || (request.body && request.body.user) || undefined;
}

function deny(reply, status, code, error) {
  return reply.code(status).send({ success: false, error, code });
}

async function authGuard(request, reply) {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') return;

  const path = (request.raw.url || request.url).split('?')[0];
  if (PUBLIC_ROUTES.has(`${method} ${path}`)) return;

  let token = null;
  const authHeader = request.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (path.startsWith('/ws/') && request.query && request.query.token) {
    token = String(request.query.token);
  }

  if (!token) {
    return deny(reply, 401, 'AUTH_REQUIRED', 'Autenticação necessária.');
  }

  const user = authService.verifyToken(token);
  if (!user) {
    return deny(reply, 401, 'AUTH_REQUIRED', 'Token inválido ou expirado.');
  }
  request.user = user;

  if (user.role === 'admin' || user.role === 'master') return;

  const targetIp = getTargetIp(request);
  const serverId = getTargetServerId(request);
  const port = getTargetPort(request);
  const sshUser = getTargetSshUser(request);

  if (USER_ROUTES.some((r) => matches(r, method, path))) {
    if (method === 'POST' && path === '/api/user/servers') {
      if (nodeRegistry.isBuiltInTarget({ serverId, ip: targetIp, port, user: sshUser }) || (targetIp && await isBlockedTargetHost(targetIp))) {
        auditService.logEvent({
          user: user.email,
          action: 'ACCESS_DENIED',
          target: targetIp || serverId || 'restricted-target',
          ip: extractClientIp(request),
          status: 'BLOCKED',
          details: `${method} ${path}: tentativa de cadastrar endereço interno/restrito`
        });
        return deny(reply, 403, 'FORBIDDEN', 'Endereço não permitido para cadastro de servidor de usuário.');
      }
    }
    return;
  }

  const scoped = USER_SCOPED_ROUTES.find((r) => matches(r, method, path));
  if (scoped) {
    if (nodeRegistry.isBuiltInTarget({ serverId, ip: targetIp, port, user: sshUser })) {
      auditService.logEvent({
        user: user.email,
        action: 'ACCESS_DENIED',
        target: serverId || targetIp || 'builtin-infra',
        ip: extractClientIp(request),
        status: 'BLOCKED',
        details: `${method} ${path}: alvo de infraestrutura reservada`
      });
      return deny(reply, 403, 'FORBIDDEN', 'Acesso negado à infraestrutura gerenciada.');
    }

    if (path === '/api/servers/connect') {
      if (!targetIp || (await isBlockedTargetHost(targetIp))) {
        auditService.logEvent({
          user: user.email,
          action: 'ACCESS_DENIED',
          target: targetIp || 'missing-ip',
          ip: extractClientIp(request),
          status: 'BLOCKED',
          details: `${method} ${path}: alvo bloqueado/ausente`
        });
        return deny(reply, 403, 'FORBIDDEN', 'Você só pode conectar servidores externos próprios.');
      }
      if (!(request.body && request.body.privateKey)) {
        return deny(reply, 403, 'FORBIDDEN', 'Chave privada do seu servidor é obrigatória.');
      }
      return;
    }

    if (!serverId) {
      auditService.logEvent({
        user: user.email,
        action: 'ACCESS_DENIED',
        target: targetIp || 'missing-server-id',
        ip: extractClientIp(request),
        status: 'BLOCKED',
        details: `${method} ${path}: serverId ausente`
      });
      return deny(reply, 403, 'FORBIDDEN', 'Informe o serverId do seu servidor cadastrado.');
    }

    const owned = userServerService.getUserServerById(user.id, serverId);
    if (!owned) {
      auditService.logEvent({
        user: user.email,
        action: 'ACCESS_DENIED',
        target: serverId,
        ip: extractClientIp(request),
        status: 'BLOCKED',
        details: `${method} ${path}: serverId não pertence ao usuário`
      });
      return deny(reply, 403, 'FORBIDDEN', 'Você só pode operar nos seus próprios servidores.');
    }

    if ((await isBlockedTargetHost(owned.ip)) || (targetIp && (await isBlockedTargetHost(targetIp)))) {
      auditService.logEvent({
        user: user.email,
        action: 'ACCESS_DENIED',
        target: owned.ip,
        ip: extractClientIp(request),
        status: 'BLOCKED',
        details: `${method} ${path}: IP bloqueado pela política de isolamento`
      });
      return deny(reply, 403, 'FORBIDDEN', 'Endereço de servidor não permitido.');
    }

    if (targetIp && normalizeHost(targetIp) !== normalizeHost(owned.ip)) {
      return deny(reply, 403, 'FORBIDDEN', 'Conflito entre ip e serverId do servidor informado.');
    }

    if (path === '/api/servers/exec') {
      const hasInlineKey = Boolean(request.body && request.body.privateKey);
      const hasStoredKey = Boolean(userServerService.getDecryptedServerKey(owned.id, user.id));
      if (!hasInlineKey && !hasStoredKey) {
        return deny(reply, 403, 'FORBIDDEN', 'Chave privada do seu servidor é obrigatória.');
      }
    }

    request.userServer = owned;
    return;
  }

  auditService.logEvent({
    user: user.email,
    action: 'ACCESS_DENIED',
    target: path,
    ip: extractClientIp(request),
    status: 'BLOCKED',
    details: `${method} ${path}: requer perfil admin`
  });
  return deny(reply, 403, 'FORBIDDEN', 'Permissão insuficiente: esta ação requer perfil de administrador.');
}

async function securityHeaders(request, reply, payload) {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Cross-Origin-Resource-Policy', 'same-site');
  if ((request.raw.url || '').startsWith('/api/')) {
    reply.header('Cache-Control', 'no-store');
  }
  return payload;
}

module.exports = { authGuard, securityHeaders };
