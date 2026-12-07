const { Client } = require('ssh2');
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const oracleScraper = require('./oracleScraper');
const { writeJsonAtomic } = require('./storageHelper');
const {
  sanitizeBashCommand,
  isValidHostAddress,
  isLoopbackHost,
  shellQuote,
  assertSafeIdentifier,
  assertSafeBranchName,
  assertSafeRepoUrl
} = require('./security');

function getHistoryFile() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  return path.join(baseDir, 'deploy_history.json');
}

const PROJECT_DIRS = {
  'lottus-api': '/home/ubuntu/api_users/api_users',
  'plataforma_ingles': '/home/ubuntu/plataforma_ingles',
  'plataforma_ingles_api': '/home/ubuntu/plataforma_ingles',
  'controle-financeiro': '/home/ubuntu/controle-financeiro',
  'controle_financeiro': '/home/ubuntu/controle-financeiro',
  'fincontrol': '/home/ubuntu/controle-financeiro',
  'cloudops_hub': '/home/ubuntu/cloudops_hub',
  'cloudops-hub': '/home/ubuntu/cloudops_hub',
  'cloud-ops-hub': '/home/ubuntu/cloudops_hub',
  'furdunco': '/home/ubuntu/furdunco_cafe_cultura',
  'furdunco_cafe_cultura': '/home/ubuntu/furdunco_cafe_cultura',
  'furdunco_backend': '/home/ubuntu/furdunco_cafe_cultura',
  'cardapio_digital': '/home/ubuntu/cardapio_digital',
  'boteco_backend': '/home/ubuntu/cardapio_digital'
};

function formatProjectLabel(project) {
  if (project === 'furdunco' || project === 'furdunco_cafe_cultura' || project === 'furdunco_backend') {
    return 'Furdunço Café & Cultura';
  }
  if (project === 'cardapio_digital' || project === 'boteco_backend') {
    return 'Boteco Sivirino';
  }
  if (project === 'controle-financeiro' || project === 'controle_financeiro' || project === 'fincontrol') {
    return 'FinControl (Gestão Financeira)';
  }
  if (project === 'cloudops_hub' || project === 'cloudops-hub' || project === 'cloud-ops-hub') {
    return 'CloudOps Hub (DevOps Console)';
  }
  if (project === 'lottus-api') return 'Lottus API';
  if (project === 'plataforma_ingles' || project === 'plataforma_ingles_api') return 'Plataforma Inglês';
  return project;
}

function resolveProjectDir(project) {
  const safe = assertSafeIdentifier(project, 'Projeto');
  return PROJECT_DIRS[safe] || `/home/ubuntu/${safe}`;
}

function getSshKey() {
  const keyPath = process.env.VM_SSH_KEY_PATH || '';
  if (keyPath && fs.existsSync(keyPath)) {
    return fs.readFileSync(keyPath, 'utf8');
  }
  if (process.env.VM_SSH_KEY) {
    return process.env.VM_SSH_KEY;
  }
  return null;
}

function runRemoteSsh(command, targetIp) {
  const secCheck = sanitizeBashCommand(command, { mode: 'internal' });
  if (!secCheck.safe) {
    return Promise.reject(new Error(`[Security Check] Comando bloqueado: ${secCheck.error}`));
  }

  const safeTargetIp = String(targetIp || '137.131.185.243').trim();
  if (isLoopbackHost(safeTargetIp)) {
    return Promise.reject(
      new Error('[Isolation Guard] runRemoteSsh bloqueou endereço loopback; utilize nodeRegistry + ssh2 na porta específica do nó.')
    );
  }
  if (!isValidHostAddress(safeTargetIp)) {
    return Promise.reject(new Error('[Security Check] Endereço de IP remoto inválido.'));
  }

  const isRemote = safeTargetIp !== '137.131.185.243';

  if (process.platform === 'linux') {
    const escapedCmd = shellQuote(command);
    const finalCmd = isRemote
      ? `ssh -i /home/ubuntu/.ssh/id_rsa -o StrictHostKeyChecking=no -o ConnectTimeout=5 ubuntu@${safeTargetIp} ${escapedCmd}`
      : command;
    return new Promise((resolve) => {
      const systemPath = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin';
      const currentPath = process.env.PATH || '';
      const finalPath = currentPath.includes('/usr/bin') ? currentPath : `${currentPath}:${systemPath}`;

      exec(finalCmd, {
        maxBuffer: 1024 * 1024 * 10,
        timeout: 30000,
        env: {
          ...process.env,
          PATH: finalPath
        }
      }, (err, stdout, stderr) => {
        resolve({
          stdout: stdout ? stdout.trim() : '',
          stderr: stderr ? stderr.trim() : '',
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0
        });
      });
    });
  }

  return new Promise((resolve, reject) => {
    const key = getSshKey();
    if (!key) {
      return reject(new Error('Chave SSH da VM nao encontrada no caminho configurado.'));
    }

    const targetHost = isRemote ? safeTargetIp : (process.env.VM_HOST || '137.131.185.243');
    const conn = new Client();
    let settled = false;
    const timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { conn.end(); } catch {}
      const err = new Error('Timeout na execução SSH com a VM.');
      err.code = 'ETIMEDOUT';
      err.isTimeout = true;
      reject(err);
    }, 30000);
    if (timeoutId.unref) timeoutId.unref();

    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timeoutId);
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
          clearTimeout(timeoutId);
          conn.end();
          if (settled) return;
          settled = true;
          resolve({ stdout: stdout.trim(), stderr: stderr.trim(), code: code ?? 0 });
        });
      });
    }).on('error', (err) => {
      clearTimeout(timeoutId);
      if (settled) return;
      settled = true;
      const wrapped = new Error('Falha na conexao SSH com a VM: ' + err.message);
      if (err.code === 'ETIMEDOUT' || err.isTimeout || /timed out/i.test(err.message || '') || err.level === 'client-timeout') {
        wrapped.code = 'ETIMEDOUT';
        wrapped.isTimeout = true;
      }
      reject(wrapped);
    }).connect({
      host: targetHost,
      port: Number(process.env.VM_PORT || 22),
      username: process.env.VM_USER || 'ubuntu',
      privateKey: key,
      readyTimeout: 10000
    });
  });
}

function loadHistory() {
  const historyFile = getHistoryFile();
  try {
    if (fs.existsSync(historyFile)) {
      const data = fs.readFileSync(historyFile, 'utf8');
      const parsed = JSON.parse(data);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (err) {
    console.error('Erro ao ler deploy_history.json:', err.message);
  }
  return [
    {
      id: 'dep-9753',
      timestamp: '18/09/2026, 11:55:19',
      project: 'Boteco Sivirino',
      type: 'DEPLOY',
      branch: 'main',
      commitHash: '9ceeaff',
      commitMessage: 'feat: interceptor de telemetria enviando erros em tempo real para CloudOps Hub',
      author: 'Vinicius Lourenco',
      duration: '55.9s',
      status: 'Sucesso'
    }
  ];
}

function saveHistory(history) {
  try {
    writeJsonAtomic(getHistoryFile(), history.slice(0, 15));
  } catch (err) {
    console.error('Erro ao salvar deploy_history.json:', err.message);
  }
}

async function executeDeploy({ project = 'cardapio_digital', branch = 'main', actor = 'Vinicius Lourenco' }) {
  const safeProject = assertSafeIdentifier(project, 'Projeto');
  const safeBranch = assertSafeBranchName(branch);
  const targetDir = resolveProjectDir(safeProject);

  const startTime = Date.now();
  const timestamp = new Date().toLocaleTimeString('pt-BR');
  const logs = [];

  logs.push(`[${timestamp}] 🚀 Iniciando pipeline de Deploy Real via SSH na VM (${process.env.VM_HOST || '137.131.185.243'})...`);

  let commitHash = 'latest';
  let commitMsg = 'Deploy efetuado com sucesso';

  try {
    const qDir = shellQuote(targetDir);
    const qBranch = shellQuote(safeBranch);

    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Acessando diretório ${targetDir} na VM...`);
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Executando: git fetch origin && git checkout ${safeBranch} && git pull origin ${safeBranch}...`);

    const gitPullRes = await runRemoteSsh(`cd ${qDir} && git fetch origin && git checkout ${qBranch} && git pull origin ${qBranch}`);
    if (gitPullRes.stdout) {
      gitPullRes.stdout.split('\n').forEach((l) => logs.push(`[Git] ${l}`));
    }

    const gitInfo = await runRemoteSsh(`cd ${qDir} && git rev-parse --short HEAD && git log -1 --pretty=%B`);
    const infoParts = (gitInfo.stdout || '').split('\n');
    commitHash = infoParts[0] || 'head';
    commitMsg = (infoParts[1] || 'Atualizacao de codigo').trim();
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Commit em execucao: [${commitHash}] ${commitMsg}`);

    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Atualizando serviços...`);
    const dockerRes = await runRemoteSsh(`cd ${qDir} && (docker compose up -d --build 2>/dev/null || pm2 reload all 2>/dev/null || docker restart plataforma_ingles_api 2>/dev/null || true)`);
    if (dockerRes.stdout) {
      dockerRes.stdout.split('\n').forEach((l) => logs.push(`[Deploy] ${l}`));
    }

    const psRes = await runRemoteSsh(`docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}" | head -n 10`);
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Status dos containers:`);
    (psRes.stdout || '').split('\n').forEach((l) => logs.push(`  ${l}`));

    const durationSeconds = ((Date.now() - startTime) / 1000).toFixed(1) + 's';
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] ✅ Deploy Real concluído com sucesso em ${durationSeconds}!`);

    const history = loadHistory();
    const newEntry = {
      id: `dep-${Date.now().toString().slice(-4)}`,
      timestamp: new Date().toLocaleString('pt-BR'),
      project: formatProjectLabel(safeProject),
      type: 'DEPLOY',
      branch: safeBranch,
      commitHash,
      commitMessage: commitMsg,
      author: actor,
      duration: durationSeconds,
      status: 'Sucesso'
    };
    history.unshift(newEntry);
    saveHistory(history);

    oracleScraper.sendWhatsAppNotification(
      `🚀 *CloudOps Hub:* Deploy Real concluído com êxito!\n\nProjeto: *${newEntry.project}*\nBranch: *${safeBranch}* (Commit: ${commitHash})\nDuração: ${durationSeconds}\nStatus: Containers no ar sem queda.`
    ).catch(() => {});

    return {
      success: true,
      project: safeProject,
      branch: safeBranch,
      commitHash,
      duration: durationSeconds,
      message: `Deploy de ${safeProject} executado com êxito na VM!`,
      logs,
      history: history.slice(0, 10)
    };
  } catch (err) {
    const durationSeconds = ((Date.now() - startTime) / 1000).toFixed(1) + 's';
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] ❌ Erro durante deploy SSH: ${err.message}`);

    const history = loadHistory();
    history.unshift({
      id: `dep-${Date.now().toString().slice(-4)}`,
      timestamp: new Date().toLocaleString('pt-BR'),
      project: safeProject,
      type: 'DEPLOY',
      branch: safeBranch,
      commitHash: 'failed',
      commitMessage: err.message,
      author: actor,
      duration: durationSeconds,
      status: 'Falha'
    });
    saveHistory(history);

    throw new Error(err.message);
  }
}

async function executeRollback({ project = 'app_service', actor = 'DevOps CI/CD' }) {
  const safeProject = assertSafeIdentifier(project, 'Projeto');
  const targetDir = resolveProjectDir(safeProject);

  const startTime = Date.now();
  const timestamp = new Date().toLocaleTimeString('pt-BR');
  const logs = [];

  logs.push(`[${timestamp}] ⏪ ACIONANDO ROLLBACK DE EMERGÊNCIA (Desfazendo último deploy)...`);

  try {
    const qDir = shellQuote(targetDir);
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Executando git reset --hard HEAD~1 em ${targetDir}...`);

    const resetRes = await runRemoteSsh(`cd ${qDir} && git reset --hard HEAD~1`);
    logs.push(`[Git] ${resetRes.stdout || ''}`);

    const gitInfo = await runRemoteSsh(`cd ${qDir} && git rev-parse --short HEAD && git log -1 --pretty=%B`);
    const infoParts = (gitInfo.stdout || '').split('\n');
    const commitHash = infoParts[0] || 'restored';
    const commitMsg = (infoParts[1] || 'Versao anterior restaurada').trim();
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Versão restaurada: [${commitHash}] ${commitMsg}`);

    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Recriando containers Docker na versão anterior...`);
    const dockerRes = await runRemoteSsh(`cd ${qDir} && docker compose up -d --build`);
    if (dockerRes.stdout) {
      dockerRes.stdout.split('\n').forEach((l) => logs.push(`[Docker] ${l}`));
    }

    const durationSeconds = ((Date.now() - startTime) / 1000).toFixed(1) + 's';
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] ✅ ROLLBACK CONCLUÍDO COM SUCESSO! A aplicação voltou ao estado estável anterior.`);

    const history = loadHistory();
    const newEntry = {
      id: `rol-${Date.now().toString().slice(-4)}`,
      timestamp: new Date().toLocaleString('pt-BR'),
      project: formatProjectLabel(safeProject),
      type: 'ROLLBACK',
      branch: 'main',
      commitHash,
      commitMessage: `Reversão para versão estável: ${commitMsg}`,
      author: actor,
      duration: durationSeconds,
      status: 'Sucesso'
    };
    history.unshift(newEntry);
    saveHistory(history);

    oracleScraper.sendWhatsAppNotification(
      `⚠️ *CloudOps Hub:* ROLLBACK EXECUTADO COM SUCESSO!\n\nProjeto: *${newEntry.project}*\nVersão restaurada: *${commitHash}*\nStatus: Aplicação restabelecida.`
    ).catch(() => {});

    return {
      success: true,
      project: safeProject,
      targetDir,
      commitHash,
      duration: durationSeconds,
      message: 'Rollback executado! Versão estável anterior restabelecida no ar.',
      logs,
      history: history.slice(0, 10)
    };
  } catch (err) {
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] ❌ Erro ao executar rollback: ${err.message}`);
    throw new Error(err.message);
  }
}

async function setupGitOnVm({ name, email, githubUser, githubToken }) {
  const logs = [];
  const timestamp = new Date().toLocaleTimeString('pt-BR');

  logs.push(`[${timestamp}] 🚀 Iniciando configuração automática do Git na VM via SSH...`);

  if (typeof name !== 'string' || typeof email !== 'string' || !name.trim() || !email.trim()) {
    const err = new Error('Nome e E-mail são obrigatórios para configurar o Git.');
    err.statusCode = 400;
    throw err;
  }

  const cleanName = name.trim();
  const cleanEmail = email.trim();
  if (cleanName.length > 100 || !/^[\p{L}\p{N} ._-]{1,100}$/u.test(cleanName)) {
    const err = new Error('Nome de usuário Git inválido.');
    err.statusCode = 400;
    throw err;
  }
  if (!/^[^\s@"'`\\;|&<>$(){}#\r\n\0]{1,64}@[^\s@"'`\\;|&<>$(){}#\r\n\0]{1,253}$/.test(cleanEmail)) {
    const err = new Error('E-mail Git inválido.');
    err.statusCode = 400;
    throw err;
  }

  let cleanUserHandle = '';
  if (githubUser !== undefined && githubUser !== null && githubUser !== '') {
    if (typeof githubUser !== 'string') {
      const err = new Error('Usuário GitHub inválido.');
      err.statusCode = 400;
      throw err;
    }
    cleanUserHandle = githubUser.trim();
    if (!/^[a-zA-Z0-9-]{1,39}$/.test(cleanUserHandle)) {
      const err = new Error('Usuário GitHub inválido.');
      err.statusCode = 400;
      throw err;
    }
  } else {
    cleanUserHandle = cleanName.replace(/[^a-zA-Z0-9-]/g, '') || 'git-user';
  }

  let cleanToken = '';
  if (githubToken !== undefined && githubToken !== null && githubToken !== '') {
    if (typeof githubToken !== 'string') {
      const err = new Error('Token GitHub inválido.');
      err.statusCode = 400;
      throw err;
    }
    if (githubToken.trim()) {
      cleanToken = githubToken.trim();
      if (/[\s\r\n\0]/.test(cleanToken)) {
        const err = new Error('Token GitHub inválido.');
        err.statusCode = 400;
        throw err;
      }
    }
  }

  logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Verificando instalação do Git...`);
  await runRemoteSsh('which git || (sudo apt-get update -qq && sudo apt-get install -y -qq git)');

  const gitVersionRes = await runRemoteSsh('git --version');
  const gitVersion = gitVersionRes.stdout || 'Git instalado';
  logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] ${gitVersion}`);

  logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Configurando git config --global user.name...`);
  await runRemoteSsh(`git config --global user.name ${shellQuote(cleanName)}`);
  await runRemoteSsh(`git config --global user.email ${shellQuote(cleanEmail)}`);
  await runRemoteSsh('git config --global credential.helper store');
  logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Identidade Git registrada: ${cleanName} <${cleanEmail}>`);

  if (cleanToken) {
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Salvando token de autenticação permanente para @${cleanUserHandle}...`);
    const credLine = `https://${cleanUserHandle}:${cleanToken}@github.com\n`;
    const b64Creds = Buffer.from(credLine, 'utf8').toString('base64');
    await runRemoteSsh(`printf '%s' ${shellQuote(b64Creds)} | base64 -d > ~/.git-credentials && chmod 600 ~/.git-credentials`);
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] ✅ Credenciais salvas em ~/.git-credentials! Downloads e envios não pedirão senha.`);
  }

  logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Verificando chave SSH para repositórios privados...`);
  await runRemoteSsh(`[ -f ~/.ssh/id_ed25519 ] || ssh-keygen -t ed25519 -C ${shellQuote(cleanEmail)} -f ~/.ssh/id_ed25519 -N ""`);
  const pubKeyRes = await runRemoteSsh('cat ~/.ssh/id_ed25519.pub 2>/dev/null || cat ~/.ssh/id_rsa.pub 2>/dev/null');
  const deployKeyPublic = pubKeyRes.stdout || '';

  if (deployKeyPublic) {
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Deploy Key (SSH pública) pronta para repositórios privados.`);
  }

  logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] ✅ Setup do Git na VM concluído com 100% de sucesso!`);

  oracleScraper.sendWhatsAppNotification(
    `⚡ *CloudOps Hub:* Git configurado com sucesso na VM!\n\nUsuário: *${cleanName}* (${cleanEmail})\nStatus: Git ativo e autenticado para deploys automáticos.`
  ).catch(() => {});

  return {
    success: true,
    gitVersion,
    name: cleanName,
    email: cleanEmail,
    deployKeyPublic,
    logs
  };
}

async function getGitVmStatus() {
  try {
    const gitRes = await runRemoteSsh('git --version 2>/dev/null');
    const nameRes = await runRemoteSsh('git config --global user.name 2>/dev/null');
    const emailRes = await runRemoteSsh('git config --global user.email 2>/dev/null');
    const hasCreds = await runRemoteSsh('[ -f ~/.git-credentials ] && echo "yes" || echo "no"');

    return {
      success: true,
      installed: !!gitRes.stdout,
      version: gitRes.stdout || 'Não instalado',
      name: nameRes.stdout || 'Não configurado',
      email: emailRes.stdout || 'Não configurado',
      hasStoredCredentials: (hasCreds.stdout || '').includes('yes')
    };
  } catch (err) {
    return {
      success: false,
      installed: false,
      error: err.message
    };
  }
}

async function cloneAndLaunchProject({ repoUrl, projectName, branch = 'main', runMode = 'docker', port = '', actor = 'Vinicius Lourenco' }) {
  const startTime = Date.now();
  const timestamp = new Date().toLocaleTimeString('pt-BR');
  const logs = [];

  const safeRepoUrl = assertSafeRepoUrl(repoUrl);
  const safeBranch = assertSafeBranchName(branch);

  const allowedModes = new Set(['docker', 'pm2', 'clone_only']);
  if (!allowedModes.has(runMode)) {
    const err = new Error('runMode inválido (permitidos: docker, pm2, clone_only).');
    err.statusCode = 400;
    throw err;
  }

  let rawFolder = projectName ? String(projectName).trim() : '';
  if (!rawFolder) {
    const parts = safeRepoUrl.split('/');
    const last = parts[parts.length - 1] || 'app';
    rawFolder = last.replace(/\.git$/, '');
  }
  const folder = assertSafeIdentifier(rawFolder, 'Nome do projeto');
  const targetDir = `/home/ubuntu/${folder}`;
  const qDir = shellQuote(targetDir);
  const qBranch = shellQuote(safeBranch);
  const qRepo = shellQuote(safeRepoUrl);
  const qFolder = shellQuote(folder);

  logs.push(`[${timestamp}] 📦 Iniciando clone e inicialização do projeto "${folder}" na VM...`);

  const checkDir = await runRemoteSsh(`[ -d ${qDir} ] && echo "exists" || echo "not_exists"`);
  if ((checkDir.stdout || '').includes('exists')) {
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Diretório ${targetDir} já existe na VM. Atualizando código (git pull)...`);
    const pullRes = await runRemoteSsh(`cd ${qDir} && git fetch origin && git checkout ${qBranch} && git pull origin ${qBranch}`);
    logs.push(`[Git] ${pullRes.stdout || 'Repositório atualizado'}`);
  } else {
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Clonando ${safeRepoUrl} (branch: ${safeBranch}) para ${targetDir}...`);
    const cloneRes = await runRemoteSsh(`git clone -b ${qBranch} ${qRepo} ${qDir}`);
    logs.push(`[Git] ${cloneRes.stdout || cloneRes.stderr || 'Clone concluído com sucesso'}`);
  }

  if (runMode === 'docker') {
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Compilando e subindo containers Docker (docker compose up -d --build)...`);
    const dockerRes = await runRemoteSsh(`cd ${qDir} && (docker compose up -d --build || docker-compose up -d --build)`);
    if (dockerRes.stdout) dockerRes.stdout.split('\n').forEach((l) => logs.push(`[Docker] ${l}`));
    if (dockerRes.stderr) dockerRes.stderr.split('\n').forEach((l) => logs.push(`[Docker Info] ${l}`));
  } else if (runMode === 'pm2') {
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Instalando dependências e iniciando processo PM2...`);
    await runRemoteSsh(`cd ${qDir} && (npm install --production || true)`);
    const pm2Res = await runRemoteSsh(`cd ${qDir} && (source ~/.bashrc 2>/dev/null; pm2 start server.js --name ${qFolder} || pm2 start index.js --name ${qFolder} || pm2 start app.js --name ${qFolder} || pm2 start npm --name ${qFolder} -- start)`);
    logs.push(`[PM2] ${pm2Res.stdout || 'Processo registrado no PM2'}`);
  } else {
    logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] Modo clone_only: Repositório baixado e pronto em ${targetDir}.`);
  }

  const durationSeconds = ((Date.now() - startTime) / 1000).toFixed(1) + 's';
  logs.push(`[${new Date().toLocaleTimeString('pt-BR')}] ✅ Projeto ${folder} lançado com sucesso na VM em ${durationSeconds}!`);

  const history = loadHistory();
  const newEntry = {
    id: `dep-${Date.now().toString().slice(-4)}`,
    timestamp: new Date().toLocaleString('pt-BR'),
    project: folder,
    type: 'NOVO PROJETO',
    branch: safeBranch,
    commitHash: 'initial',
    commitMessage: `Clone & Launch do repositório: ${safeRepoUrl} (${runMode})`,
    author: actor,
    duration: durationSeconds,
    status: 'Sucesso'
  };
  history.unshift(newEntry);
  saveHistory(history);

  oracleScraper.sendWhatsAppNotification(
    `🚀 *CloudOps Hub:* Novo projeto *${folder}* adicionado na VM com sucesso!\n\nOrigem: ${safeRepoUrl}\nModo: ${runMode.toUpperCase()}\nDuração: ${durationSeconds}`
  ).catch(() => {});

  return {
    success: true,
    folder,
    targetDir,
    runMode,
    duration: durationSeconds,
    logs,
    history: history.slice(0, 10)
  };
}

function getDeployHistory() {
  return loadHistory().slice(0, 10);
}

function appendDeployHistory(record) {
  const history = loadHistory();
  history.unshift(record);
  saveHistory(history);
  return history;
}

module.exports = {
  executeDeploy,
  executeRollback,
  getDeployHistory,
  appendDeployHistory,
  setupGitOnVm,
  getGitVmStatus,
  cloneAndLaunchProject,
  runRemoteSsh,
  resolveProjectDir
};
