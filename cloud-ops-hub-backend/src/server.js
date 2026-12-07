if (!process.env.SKIP_DOTENV) {
  require('dotenv').config();
}

const Fastify = require('fastify');
const cors = require('@fastify/cors');
const rateLimit = require('@fastify/rate-limit');
const websocket = require('@fastify/websocket');

const { authGuard, securityHeaders } = require('./authGuard');

// Módulos de Rotas
const authRoutes = require('./routes/authRoutes');
const serverRoutes = require('./routes/serverRoutes');
const dockerRoutes = require('./routes/dockerRoutes');
const deployRoutes = require('./routes/deployRoutes');
const envRoutes = require('./routes/envRoutes');
const odisseuRoutes = require('./routes/odisseuRoutes');
const telemetryRoutes = require('./routes/telemetryRoutes');
const integrationsRoutes = require('./routes/integrationsRoutes');
const securityRoutes = require('./routes/securityRoutes');

async function buildServer(opts = {}) {
  const fastify = Fastify({
    logger: opts.logger !== undefined ? opts.logger : process.env.NODE_ENV !== 'test',
    trustProxy: true
  });

  // 1. CORS restrito: origens permitidas via CORS_ORIGINS (separadas por vírgula) + localhost em dev
  const defaultOrigins = 'https://cloudops-hub-dun.vercel.app,https://cloudopshub.com.br,https://www.cloudopshub.com.br';
  const allowedOrigins = (process.env.CORS_ORIGINS ? `${process.env.CORS_ORIGINS},${defaultOrigins}` : defaultOrigins)
    .split(',').map((s) => s.trim()).filter(Boolean);

  await fastify.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      if (allowedOrigins.includes(origin) || isLocal) return cb(null, true);
      return cb(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']
  });

  // 2. Rate Limiting Global
  await fastify.register(rateLimit, {
    max: opts.rateLimitMax || 120,
    timeWindow: '1 minute',
    allowList: opts.rateLimitAllowList !== undefined ? opts.rateLimitAllowList : ['127.0.0.1', 'localhost']
  });

  // 3. WebSockets em Tempo Real (Logs de Docker e Terminal)
  await fastify.register(websocket, {
    options: { maxPayload: 1048576 }
  });

  // 3.1 Guarda global de autenticação/autorização (deny-by-default) e headers de segurança
  fastify.addHook('preHandler', authGuard);
  fastify.addHook('onSend', securityHeaders);

  // 4. Verificação de Saúde
  fastify.get('/api/health', async () => ({
    status: 'ok',
    version: '2.0.0-modular',
    uptime: process.uptime(),
    time: new Date().toISOString()
  }));

  // 5. Registro Modular de Rotas
  await fastify.register(authRoutes);
  await fastify.register(serverRoutes);
  await fastify.register(dockerRoutes);
  await fastify.register(deployRoutes);
  await fastify.register(envRoutes);
  await fastify.register(odisseuRoutes);
  await fastify.register(telemetryRoutes);
  await fastify.register(integrationsRoutes);
  await fastify.register(securityRoutes);

  return fastify;
}

const start = async () => {
  let app = null;
  try {
    app = await buildServer();

    const cronService = require('./cronService');
    const watchdogService = require('./watchdogService');
    const oracleMetricsService = require('./oracleMetricsService');
    const cloudflareService = require('./cloudflareService');
    const db = require('./db');

    cronService.initCronScheduler();
    watchdogService.startWatchdog(3);
    oracleMetricsService.startMetricsCollector(10);
    cloudflareService.initWatchdog();
    db.startKeepAlive();

    const port = process.env.PORT || 3005;
    await app.listen({ port: Number(port), host: '0.0.0.0' });
    console.log(`🚀 [CloudOps Hub] Backend Modular & Seguro ativo na porta ${port}`);
    return app;
  } catch (err) {
    if (app && app.log) {
      app.log.error(err);
    } else {
      console.error(err);
    }
    process.exit(1);
  }
};

if (require.main === module) {
  start();
}

module.exports = { buildServer, start };
