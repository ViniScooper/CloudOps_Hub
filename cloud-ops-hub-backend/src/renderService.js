const fs = require('fs');
const path = require('path');
const secretProvider = require('./secretProvider');
const { readJsonSafe, writeJsonAtomic } = require('./storageHelper');
const { assertSafeIdentifier } = require('./security');

function getConfigFile() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  return path.join(baseDir, 'render_config.json');
}

function isMaskedSecret(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  return /^\*+$/.test(trimmed) || trimmed.includes('****') || trimmed.includes('••••');
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (timer.unref) timer.unref();
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getRenderConfig() {
  const configFile = getConfigFile();
  const rawDisk = fs.existsSync(configFile) ? (readJsonSafe(configFile, {}) || {}) : {};
  let encrypted = {};
  try {
    encrypted = await secretProvider.getSecrets('render_config');
  } catch {}

  const diskApiKey = rawDisk.apiKey && !isMaskedSecret(rawDisk.apiKey) ? rawDisk.apiKey : '';

  if (diskApiKey) {
    const nextSecrets = { apiKey: encrypted.apiKey || diskApiKey };
    try {
      await secretProvider.saveSecrets('render_config', nextSecrets);
      const { apiKey: _k, ...nonSecret } = rawDisk;
      writeJsonAtomic(configFile, nonSecret);
      encrypted = nextSecrets;
    } catch (err) {
      console.warn('[RenderService] Falha ao migrar chave da Render:', err.message);
    }
  }

  return {
    apiKey: encrypted.apiKey || diskApiKey || process.env.RENDER_API_KEY || '',
    ownerId: rawDisk.ownerId || '',
    serviceId: rawDisk.serviceId || process.env.RENDER_SERVICE_ID || '',
    serviceName: rawDisk.serviceName || 'cloudops-backend',
    antiSleepEnabled: Boolean(rawDisk.antiSleepEnabled),
    antiSleepUrl: rawDisk.antiSleepUrl || '',
    antiSleepIntervalMin: Number(rawDisk.antiSleepIntervalMin) || 10
  };
}

async function saveRenderConfig(newConfig = {}) {
  const current = await getRenderConfig();
  const configFile = getConfigFile();

  const nextApiKey = (newConfig.apiKey !== undefined && !isMaskedSecret(newConfig.apiKey))
    ? String(newConfig.apiKey).trim()
    : current.apiKey;

  await secretProvider.saveSecrets('render_config', { apiKey: nextApiKey });

  const nonSecret = {
    ownerId: newConfig.ownerId !== undefined ? String(newConfig.ownerId).trim() : current.ownerId,
    serviceId: newConfig.serviceId !== undefined ? String(newConfig.serviceId).trim() : current.serviceId,
    serviceName: newConfig.serviceName !== undefined ? String(newConfig.serviceName).trim() : current.serviceName,
    antiSleepEnabled: newConfig.antiSleepEnabled !== undefined ? Boolean(newConfig.antiSleepEnabled) : current.antiSleepEnabled,
    antiSleepUrl: newConfig.antiSleepUrl !== undefined ? String(newConfig.antiSleepUrl).trim() : current.antiSleepUrl,
    antiSleepIntervalMin: newConfig.antiSleepIntervalMin !== undefined
      ? Math.max(1, Number(newConfig.antiSleepIntervalMin) || 10)
      : current.antiSleepIntervalMin
  };

  writeJsonAtomic(configFile, nonSecret);

  return {
    ...nonSecret,
    apiKey: nextApiKey
  };
}

async function renderFetch(endpoint, options = {}, userApiKey = '') {
  const config = await getRenderConfig();
  const effectiveUserKey = isMaskedSecret(userApiKey) ? '' : String(userApiKey || '').trim();
  const apiKey = effectiveUserKey || config.apiKey;

  if (!apiKey) {
    throw new Error('Chave de API do Render não configurada. Informe sua Render API Key nas configurações.');
  }

  const url = `https://api.render.com/v1${endpoint}`;

  const response = await fetchWithTimeout(url, {
    ...options,
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });

  if (!response.ok) {
    let errText = '';
    try {
      const json = await response.json();
      errText = json.message || json.error || JSON.stringify(json);
    } catch {
      errText = await response.text();
    }
    throw new Error(`Render API [${response.status}]: ${errText}`);
  }

  if (response.status === 204) {
    return { success: true };
  }

  return await response.json();
}

async function testToken(apiKey) {
  try {
    const owners = await renderFetch('/owners?limit=5', {}, apiKey);
    if (Array.isArray(owners) && owners.length > 0) {
      const ownerObj = owners[0]?.owner || owners[0];
      return {
        valid: true,
        user: {
          id: ownerObj.id,
          name: ownerObj.name || ownerObj.email,
          email: ownerObj.email,
          type: ownerObj.type
        }
      };
    }
    return { valid: true, user: { name: 'Usuário Render' } };
  } catch (err) {
    return {
      valid: false,
      error: err.message
    };
  }
}

async function getServices(limit = 20, userApiKey = '') {
  const parsed = Number.parseInt(limit, 10);
  const safeLimit = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 100) : 20;
  const services = await renderFetch(`/services?limit=${safeLimit}`, {}, userApiKey);
  if (!Array.isArray(services)) return [];

  return services.map((s) => {
    const item = s.service || s;
    const details = item.serviceDetails || {};
    return {
      id: item.id,
      name: item.name,
      type: item.type,
      repo: item.repo,
      branch: item.branch,
      autoDeploy: item.autoDeploy,
      updatedAt: item.updatedAt,
      createdAt: item.createdAt,
      status: item.suspended === 'suspended' ? 'suspended' : 'active',
      url: details.url || (item.slug ? `https://${item.slug}.onrender.com` : null),
      env: details.env || 'node',
      region: details.region || 'oregon',
      plan: details.plan || 'starter'
    };
  });
}

async function getServiceDeploys(serviceId, limit = 10, userApiKey = '') {
  const config = await getRenderConfig();
  const rawId = serviceId || config.serviceId;
  if (!rawId) {
    return { deploys: [], error: 'Nenhum Service ID especificado ou configurado.' };
  }
  const sId = assertSafeIdentifier(String(rawId), 'Service ID');
  const parsed = Number.parseInt(limit, 10);
  const safeLimit = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 100) : 10;

  try {
    const rawDeploys = await renderFetch(`/services/${encodeURIComponent(sId)}/deploys?limit=${safeLimit}`, {}, userApiKey);
    const deploys = (Array.isArray(rawDeploys) ? rawDeploys : []).map((d) => {
      const dep = d.deploy || d;
      return {
        id: dep.id,
        status: dep.status,
        createdAt: dep.createdAt,
        updatedAt: dep.updatedAt,
        finishedAt: dep.finishedAt,
        commit: dep.commit ? {
          id: dep.commit.id ? dep.commit.id.slice(0, 7) : '',
          message: dep.commit.message || 'Deploy manual',
          createdAt: dep.commit.createdAt
        } : null,
        trigger: dep.trigger || 'manual'
      };
    });

    return {
      serviceId: sId,
      deploys,
      latestDeploy: deploys[0] || null
    };
  } catch (err) {
    console.error('[RenderService] Erro ao buscar deploys:', err.message);
    return { serviceId: sId, deploys: [], error: err.message };
  }
}

async function triggerDeploy(serviceId, clearCache = false, userApiKey = '') {
  const config = await getRenderConfig();
  const rawId = serviceId || config.serviceId;
  if (!rawId) {
    const err = new Error('Service ID do Render é obrigatório para disparar deploy.');
    err.statusCode = 400;
    throw err;
  }
  const sId = assertSafeIdentifier(String(rawId), 'Service ID');

  const payload = {
    clearCache: clearCache ? 'clear' : 'do_not_clear'
  };

  const result = await renderFetch(`/services/${encodeURIComponent(sId)}/deploys`, {
    method: 'POST',
    body: JSON.stringify(payload)
  }, userApiKey);

  return {
    success: true,
    deployId: result.id || (result.deploy && result.deploy.id),
    status: result.status || 'created',
    message: 'Deploy iniciado no Render com sucesso!'
  };
}

async function restartService(serviceId, userApiKey = '') {
  const config = await getRenderConfig();
  const rawId = serviceId || config.serviceId;
  if (!rawId) {
    const err = new Error('Service ID do Render é obrigatório para reiniciar.');
    err.statusCode = 400;
    throw err;
  }
  const sId = assertSafeIdentifier(String(rawId), 'Service ID');

  await renderFetch(`/services/${encodeURIComponent(sId)}/restart`, {
    method: 'POST'
  }, userApiKey);

  return {
    success: true,
    message: 'Comando de reinicialização enviado com sucesso para o Render.'
  };
}

module.exports = {
  getRenderConfig,
  saveRenderConfig,
  testToken,
  getServices,
  getServiceDeploys,
  triggerDeploy,
  restartService
};
