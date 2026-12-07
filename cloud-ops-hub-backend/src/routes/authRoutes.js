/**
 * authRoutes.js — Rotas de Autenticação, Usuários, Solicitações de Acesso e Auditoria
 */

const authService = require('../authService');
const emailService = require('../emailService');
const userManagementService = require('../userManagementService');
const auditService = require('../auditService');
const { extractClientIp } = require('../security');

async function authRoutes(fastify, options) {
  // Solicitação de Acesso / Cadastro de Novos Usuários
  fastify.post('/api/auth/request-access', async (request, reply) => {
    const { name, email, note } = request.body || {};
    const clientIp = extractClientIp(request);

    if (!name || !email) {
      return reply.code(400).send({ success: false, error: 'Nome e e-mail são obrigatórios.' });
    }

    const reqItem = await userManagementService.createAccessRequest({
      name: name.trim(),
      email: email.trim(),
      note: note ? note.trim() : '',
      clientIp
    });

    auditService.logEvent({
      user: email.trim().toLowerCase(),
      action: 'REQUEST_ACCESS',
      target: 'system',
      ip: clientIp,
      status: 'SUCCESS',
      details: `Solicitação de acesso por ${name}`
    });

    emailService.sendAccessRequestEmail({
      name: name.trim(),
      email: email.trim(),
      note: note ? note.trim() : ''
    }).catch(() => {});

    return {
      success: true,
      message: 'Solicitação enviada ao administrador! Aguarde as instruções de acesso por e-mail.',
      requestId: reqItem.id
    };
  });

  // Rota de Login Master Seguro (com Rate Limit estrito: 5 req/min por IP)
  fastify.post('/api/auth/login', {
    config: {
      rateLimit: {
        max: 5,
        timeWindow: '1 minute'
      }
    }
  }, async (request, reply) => {
    const { email, password } = request.body || {};
    const clientIp = extractClientIp(request);

    const res = await authService.login(email, password);

    auditService.logEvent({
      user: (email || 'anonymous').trim().toLowerCase(),
      action: 'AUTH_LOGIN',
      target: 'cloudops-hub',
      ip: clientIp,
      status: res.success ? 'SUCCESS' : 'FAILED',
      details: res.success ? 'Login realizado com sucesso' : (res.error || 'Credenciais inválidas')
    });

    if (!res.success) {
      return reply.code(401).send(res);
    }
    return res;
  });

  // Validação de Sessão / Token do Usuário
  fastify.get('/api/auth/me', async (request, reply) => {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.code(401).send({ success: false, error: 'Token não fornecido.' });
    }
    const token = authHeader.split(' ')[1];
    const user = authService.verifyToken(token);
    if (!user) {
      return reply.code(401).send({ success: false, error: 'Token inválido ou expirado.' });
    }
    return { success: true, user };
  });

  // Troca de senha do próprio usuário autenticado (rate limit estrito: 5 req/min por IP)
  fastify.post('/api/auth/change-password', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.code(401).send({ success: false, error: 'Token não fornecido.' });
    }
    const tokenUser = authService.verifyToken(authHeader.split(' ')[1]);
    if (!tokenUser) {
      return reply.code(401).send({ success: false, error: 'Token inválido ou expirado.' });
    }

    const { currentPassword, newPassword } = request.body || {};
    const res = await authService.changePassword(tokenUser.email, currentPassword, newPassword);

    auditService.logEvent({
      user: request.user?.email || tokenUser.email,
      action: 'AUTH_CHANGE_PASSWORD',
      target: 'cloudops-hub',
      ip: extractClientIp(request),
      status: res.success ? 'SUCCESS' : 'FAILED',
      details: res.success ? 'Senha alterada com sucesso' : (res.error || 'Falha ao alterar senha')
    });

    if (!res.success) {
      return reply.code(res.status || 400).send({ success: false, error: res.error });
    }
    return { success: true, message: 'Senha alterada com sucesso.' };
  });

  // Gerenciamento Administrativo de Solicitações de Acesso
  fastify.get('/api/admin/requests', async () => {
    const list = await userManagementService.getAccessRequests();
    return { success: true, requests: list };
  });

  fastify.post('/api/admin/approve-request', async (request, reply) => {
    const body = request.body || {};
    const requestId = body.requestId || body.id;
    const clientIp = extractClientIp(request);
    const actorEmail = request.user?.email || 'system';

    try {
      const result = await userManagementService.approveRequest({
        requestId,
        email: body.email,
        name: body.name
      });

      auditService.logEvent({
        user: actorEmail,
        action: 'APPROVE_USER_REQUEST',
        target: `request_${requestId || body.email || 'unknown'}`,
        ip: clientIp,
        status: result.success ? 'SUCCESS' : 'FAILED',
        details: result.message || result.error
      });

      return result;
    } catch (err) {
      auditService.logEvent({
        user: actorEmail,
        action: 'APPROVE_USER_REQUEST',
        target: `request_${requestId || body.email || 'unknown'}`,
        ip: clientIp,
        status: 'FAILED',
        details: err.message
      });
      const statusCode = err.statusCode || (err.message && err.message.includes('obrigatórios') ? 400 : (err.message && err.message.includes('não encontrado') ? 404 : 500));
      return reply.code(statusCode).send({ success: false, error: err.message });
    }
  });

  fastify.post('/api/admin/reject-request', async (request, reply) => {
    const body = request.body || {};
    const requestId = body.requestId || body.id;
    const clientIp = extractClientIp(request);
    const actorEmail = request.user?.email || 'system';

    try {
      const result = await userManagementService.rejectRequest({
        requestId,
        reason: body.reason
      });

      auditService.logEvent({
        user: actorEmail,
        action: 'REJECT_USER_REQUEST',
        target: `request_${requestId || 'unknown'}`,
        ip: clientIp,
        status: result.success ? 'SUCCESS' : 'FAILED'
      });

      if (!result.success) {
        return reply.code(400).send(result);
      }
      return result;
    } catch (err) {
      return reply.code(500).send({ success: false, error: err.message });
    }
  });

  fastify.get('/api/admin/users', async () => {
    const users = await userManagementService.listRegisteredUsers();
    return { success: true, users };
  });

  // Trilha de Auditoria (Audit Trail)
  fastify.get('/api/admin/audit-trail', async () => {
    const events = auditService.getRecentEvents(100);
    return { success: true, events, total: events.length };
  });
}

module.exports = authRoutes;
