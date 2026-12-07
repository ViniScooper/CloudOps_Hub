const fs = require('fs');
const path = require('path');
const secretProvider = require('./secretProvider');
const { readJsonSafe, writeJsonAtomic } = require('./storageHelper');

function getConfigFile() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  return path.join(baseDir, 'vercel_config.json');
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

function normalizeVercelProject(name) {
  if (!name || typeof name !== 'string') return '';
  const clean = name.trim();
  const map = {
    cloudops_hub: 'cloudops-hub',
    controle_financeiro: 'controle-financeiro'
  };
  return map[clean] || clean;
}

async function getVercelConfig() {
  const configFile = getConfigFile();
  const rawDisk = fs.existsSync(configFile) ? (readJsonSafe(configFile, {}) || {}) : {};
  let encrypted = {};
  try {
    encrypted = await secretProvider.getSecrets('vercel_config');
  } catch {}

  const diskToken = rawDisk.token && !isMaskedSecret(rawDisk.token) ? rawDisk.token : '';
  const diskHook = rawDisk.deployHookUrl && !isMaskedSecret(rawDisk.deployHookUrl) ? rawDisk.deployHookUrl : '';

  // Auto-migração: move credenciais em plaintext de vercel_config.json para vercel_config.enc
  if (diskToken || diskHook) {
    const nextSecrets = {
      token: encrypted.token || diskToken,
      deployHookUrl: encrypted.deployHookUrl || diskHook
    };
    try {
      await secretProvider.saveSecrets('vercel_config', nextSecrets);
      const { token: _t, deployHookUrl: _h, ...nonSecret } = rawDisk;
      writeJsonAtomic(configFile, nonSecret);
      encrypted = nextSecrets;
    } catch (err) {
      console.warn('[VercelService] Falha ao migrar segredos da Vercel:', err.message);
    }
  }

  return {
    token: encrypted.token || diskToken || process.env.VERCEL_TOKEN || '',
    projectName: rawDisk.projectName || process.env.VERCEL_PROJECT_NAME || '',
    teamId: rawDisk.teamId || process.env.VERCEL_TEAM_ID || '',
    deployHookUrl: encrypted.deployHookUrl || diskHook || process.env.VERCEL_DEPLOY_HOOK_URL || '',
    productionDomain: rawDisk.productionDomain || process.env.VERCEL_DOMAIN || ''
  };
}

async function saveVercelConfig(newConfig = {}) {
  const current = await getVercelConfig();
  const configFile = getConfigFile();

  const nextToken = (newConfig.token !== undefined && !isMaskedSecret(newConfig.token))
    ? String(newConfig.token).trim()
    : current.token;

  const nextHook = (newConfig.deployHookUrl !== undefined && !isMaskedSecret(newConfig.deployHookUrl))
    ? String(newConfig.deployHookUrl).trim()
    : current.deployHookUrl;

  await secretProvider.saveSecrets('vercel_config', {
    token: nextToken,
    deployHookUrl: nextHook
  });

  const nonSecret = {
    projectName: newConfig.projectName !== undefined ? String(newConfig.projectName).trim() : current.projectName,
    teamId: newConfig.teamId !== undefined ? String(newConfig.teamId).trim() : current.teamId,
    productionDomain: newConfig.productionDomain !== undefined ? String(newConfig.productionDomain).trim() : current.productionDomain
  };

  writeJsonAtomic(configFile, nonSecret);

  return {
    ...nonSecret,
    token: nextToken,
    deployHookUrl: nextHook
  };
}

async function vercelFetch(endpoint, options = {}, userToken = '') {
  const config = await getVercelConfig();
  const effectiveUserToken = isMaskedSecret(userToken) ? '' : String(userToken || '').trim();
  const token = effectiveUserToken || config.token;

  if (!token) {
    throw new Error('Token da Vercel não configurado. Por favor, informe seu token no topo da página.');
  }

  let url = `https://api.vercel.com${endpoint}`;
  if (config.teamId && !url.includes('teamId=')) {
    url += (url.includes('?') ? '&' : '?') + `teamId=${encodeURIComponent(config.teamId)}`;
  }

  const response = await fetchWithTimeout(url, {
    ...options,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });

  if (!response.ok) {
    let errText = '';
    try {
      const json = await response.json();
      errText = json.error?.message || JSON.stringify(json);
    } catch {
      errText = await response.text();
    }
    throw new Error(`Vercel API [${response.status}]: ${errText}`);
  }

  return await response.json();
}

async function testToken(token) {
  try {
    const user = await vercelFetch('/v2/user', {}, token);
    return {
      valid: true,
      user: {
        username: user.user?.username || user.username,
        email: user.user?.email || user.email,
        name: user.user?.name || user.name
      }
    };
  } catch (err) {
    return {
      valid: false,
      error: err.message
    };
  }
}

async function getDeployments(limit = 10, userToken = '', projectName = '') {
  const config = await getVercelConfig();
  const effectiveUserToken = isMaskedSecret(userToken) ? '' : String(userToken || '').trim();
  const token = effectiveUserToken || config.token;
  const targetProject = normalizeVercelProject(projectName || config.projectName);
  const parsedLimit = Number.parseInt(limit, 10);
  const safeLimit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 100) : 10;

  if (!token) {
    return {
      configured: false,
      projectName: targetProject,
      productionDomain: config.productionDomain,
      deployments: [],
      message: 'Token de acesso da Vercel ainda não configurado.'
    };
  }

  try {
    const qs = new URLSearchParams({ limit: String(safeLimit) });
    if (targetProject) {
      qs.set('app', targetProject);
    }
    const data = await vercelFetch(`/v6/deployments?${qs.toString()}`, {}, token);

    const deployments = (data.deployments || []).map((d) => ({
      id: d.uid || d.id,
      name: d.name,
      url: d.url ? `https://${d.url}` : '',
      state: d.state || d.status || 'READY',
      target: d.target || (d.meta?.githubCommitRef === 'main' ? 'production' : 'preview'),
      createdAt: d.created || d.createdAt,
      buildingAt: d.buildingAt,
      readyAt: d.ready,
      creator: {
        username: d.creator?.username || 'DevOps',
        email: d.creator?.email || ''
      },
      meta: {
        branch: d.meta?.githubCommitRef || d.meta?.branch || 'main',
        commitMessage: d.meta?.githubCommitMessage || 'Atualização no repositório',
        commitSha: d.meta?.githubCommitSha || d.meta?.commit || '',
        commitAuthor: d.meta?.githubCommitAuthorName || 'DevOps'
      }
    }));

    return {
      configured: true,
      projectName: targetProject,
      productionDomain: config.productionDomain,
      total: deployments.length,
      latest: deployments[0] || null,
      deployments
    };
  } catch (err) {
    return {
      configured: true,
      error: err.message,
      projectName: targetProject,
      productionDomain: config.productionDomain,
      deployments: []
    };
  }
}

async function triggerRedeploy(optionsOrId = '', userTokenArg = '', projectNameArg = '') {
  const config = await getVercelConfig();

  let deploymentId = '';
  let userToken = userTokenArg;
  let projectName = projectNameArg;

  if (typeof optionsOrId === 'object' && optionsOrId !== null) {
    deploymentId = optionsOrId.deploymentId || '';
    userToken = optionsOrId.userToken || userToken || '';
    projectName = optionsOrId.projectName || optionsOrId.project || projectName || '';
  } else {
    deploymentId = optionsOrId || '';
  }

  const effectiveUserToken = isMaskedSecret(userToken) ? '' : String(userToken || '').trim();
  const token = effectiveUserToken || config.token;
  const targetProject = normalizeVercelProject(projectName || config.projectName);

  if (
    config.deployHookUrl &&
    config.deployHookUrl.startsWith('https://api.vercel.com/') &&
    (!projectName || normalizeVercelProject(projectName) === normalizeVercelProject(config.projectName))
  ) {
    try {
      const hookRes = await fetchWithTimeout(config.deployHookUrl, { method: 'POST' }, 15000);
      if (hookRes.ok) {
        const hookData = await hookRes.json().catch(() => ({}));
        return {
          success: true,
          method: 'deploy_hook',
          message: `🚀 Redeploy disparado com sucesso via Vercel Deploy Hook para ${targetProject}!`,
          data: hookData
        };
      }
    } catch (e) {
      console.warn('[VercelService] Falha no deploy hook, tentando via API direta:', e.message);
    }
  }

  if (!token) {
    throw new Error('Token da Vercel não configurado para executar o redeploy.');
  }

  if (deploymentId) {
    try {
      const res = await vercelFetch(
        '/v13/deployments?forceNew=1',
        {
          method: 'POST',
          body: JSON.stringify({
            name: targetProject,
            deploymentId
          })
        },
        token
      );
      return {
        success: true,
        method: 'redeploy_api',
        message: `🚀 Redeploy de ${targetProject} disparado com sucesso na Vercel!`,
        deployment: res
      };
    } catch (apiErr) {
      console.warn('[VercelService] Erro ao recompilar por ID, tentando pelo projeto:', apiErr.message);
    }
  }

  const current = await getDeployments(5, token, targetProject);
  const targetDep = current.deployments?.find((d) => d.state === 'READY') || current.latest;
  const targetId = targetDep?.id;

  if (!targetId) {
    throw new Error(`Nenhum deployment prévio encontrado no projeto "${targetProject}" para recompilar.`);
  }

  const res = await vercelFetch(
    '/v13/deployments?forceNew=1',
    {
      method: 'POST',
      body: JSON.stringify({
        name: targetProject,
        deploymentId: targetId
      })
    },
    token
  );

  return {
    success: true,
    method: 'redeploy_api',
    message: `🚀 Redeploy da versão de produção de ${targetProject} iniciado com sucesso na Vercel!`,
    deployment: res
  };
}

module.exports = {
  getVercelConfig,
  saveVercelConfig,
  testToken,
  getDeployments,
  triggerRedeploy
};
