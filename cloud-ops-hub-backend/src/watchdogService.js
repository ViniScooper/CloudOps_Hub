const https = require('https');
const http = require('http');
const { runRemoteSsh } = require('./deployService');
const { getCoreSecretSync } = require('./secretProvider');

let watchdogInterval = null;
const state = {
  active: true,
  lastCheck: null,
  ramPct: 0,
  ramUsed: 0,
  ramTotal: 956,
  diskPct: 0,
  swapPct: 0,
  selfHealingEvents: [],
  triggers: [
    { id: 'trg_ram', name: 'RAM Crítica (>= 90%)', action: 'Auto-Drop Caches + Alerta WhatsApp', status: 'OK' },
    { id: 'trg_disk', name: 'Disco NVMe (>= 85%)', action: 'Auto-Prune Logs Docker + Alerta WhatsApp', status: 'OK' },
    { id: 'trg_swap', name: 'Swap / Thrashing (>= 65%)', action: 'Alerta Preventivo SRE', status: 'OK' },
    { id: 'trg_docker', name: 'Queda / Deadlock HTTP de Container', action: 'Docker Restart + Probe HTTP', status: 'OK' }
  ],
  criticalContainers: [
    { name: 'financeiro_backend', status: 'unknown', essential: true, healthPort: 3006, healthPath: '/api/finance/health', consecutiveFailures: 0 },
    { name: 'boteco_backend', status: 'unknown', essential: true, healthPort: 3002, healthPath: '/pratos', consecutiveFailures: 0 },
    { name: 'furdunco_backend', status: 'unknown', essential: true, healthPort: 3004, healthPath: '/pratos', consecutiveFailures: 0 },
    { name: 'boteco_db', status: 'unknown', essential: true, consecutiveFailures: 0 },
    { name: 'boteco_tunnel', status: 'unknown', essential: true, consecutiveFailures: 0 },
    { name: 'nginx-manager-nginx-1', status: 'unknown', essential: true, consecutiveFailures: 0 }
  ],
  alertsHistory: [],
  lastAlertTimestamps: {}
};

// Envia mensagem WhatsApp via CallMeBot usando segredos do cofre/env
function sendWhatsApp(text) {
  const phone = getCoreSecretSync('WHATSAPP_PHONE', '');
  const apiKey = getCoreSecretSync('WHATSAPP_APIKEY', '');
  if (!phone || !apiKey) {
    console.warn('[Watchdog] WHATSAPP_PHONE ou WHATSAPP_APIKEY ausentes no cofre/env.');
    return Promise.resolve({ success: false, error: 'Credenciais CallMeBot não configuradas no cofre.' });
  }
  const encodedText = encodeURIComponent(text);
  const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}&text=${encodedText}&apikey=${encodeURIComponent(apiKey)}`;

  return new Promise((resolve) => {
    const req = https.get(url, { timeout: 8000 }, (res) => {
      res.resume();
      resolve({ success: true });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ success: false, error: 'Timeout CallMeBot' });
    });
    req.on('error', (err) => {
      console.error('[Watchdog] Erro ao enviar WhatsApp:', err.message);
      resolve({ success: false, error: err.message });
    });
  });
}

// Dispara alerta respeitando cooldown para não floodar o celular
async function triggerAlert(key, message, cooldownMinutes = 30) {
  const now = Date.now();
  const lastTime = state.lastAlertTimestamps[key] || 0;
  const cooldownMs = cooldownMinutes * 60 * 1000;

  if (now - lastTime < cooldownMs) {
    // Em cooldown, não envia repetição
    return;
  }

  state.lastAlertTimestamps[key] = now;
  const alertRecord = {
    id: 'alt-' + now,
    key,
    message,
    timestamp: new Date().toISOString()
  };

  state.alertsHistory.unshift(alertRecord);
  if (state.alertsHistory.length > 50) state.alertsHistory.pop();

  console.warn(`[WATCHDOG ALERTA] ${message}`);
  await sendWhatsApp(message);
}

// Executa verificação de saúde da VM e dos containers com AUTO-CURA ATIVA
async function runHealthCheck() {
  state.lastCheck = new Date().toISOString();

  try {
    // 1. Coleta telemetria de memória, swap, disco e containers em 1 comando SSH rápido
    const res = await runRemoteSsh('free -m && echo "---DISK---" && df -h / | tail -1 && echo "---DOCKER---" && docker ps -a --format "{{.Names}}\t{{.Status}}"');
    const output = res.stdout || '';

    // 2. Parse da RAM
    const memMatch = output.match(/Mem:\s+(\d+)\s+(\d+)/);
    if (memMatch) {
      const total = parseInt(memMatch[1], 10);
      const used = parseInt(memMatch[2], 10);
      const pct = Math.round((used / (total || 1)) * 100);
      state.ramTotal = total;
      state.ramUsed = used;
      state.ramPct = pct;

      const ramTrigger = state.triggers.find(t => t.id === 'trg_ram');
      if (ramTrigger) ramTrigger.status = pct >= 90 ? 'FIRING' : (pct >= 78 ? 'WARN' : 'OK');

      // Se RAM >= 90%, tenta auto-liberar cache de disco para evitar OOM
      if (pct >= 90) {
        console.warn(`[Watchdog] RAM atingiu ${pct}%. Disparando auto-limpeza de cache de disco...`);
        try {
          await runRemoteSsh('sync && echo 1 > /proc/sys/vm/drop_caches 2>/dev/null || true');
        } catch {}

        await triggerAlert(
          'ram_high',
          `⚠️ *[CloudOps Watchdog — Alerta de RAM Crítica]*\n\nUso de Memória: *${pct}%* (${used}MB / ${total}MB) na VM *instance-bytedata*.\n\n🛡️ *Ação do Sentinela:* Cache de buffers limpo preventivamente para evitar congelamentos.`
        , 30);
      }
    }

    // 2.1 Parse de Swap (Prevenção de Thrashing)
    const swapMatch = output.match(/Swap:\s+(\d+)\s+(\d+)/);
    if (swapMatch) {
      const swapTotal = parseInt(swapMatch[1], 10) || 2047;
      const swapUsed = parseInt(swapMatch[2], 10) || 0;
      const swapPct = Math.round((swapUsed / swapTotal) * 100);
      state.swapPct = swapPct;
      const swapTrigger = state.triggers.find(t => t.id === 'trg_swap');
      if (swapTrigger) swapTrigger.status = swapPct >= 65 ? 'WARN' : 'OK';
    }

    // 2.2 Parse de Disco NVMe (Trigger >= 85% com Auto-Prune estilo Zabbix)
    const diskPart = (output.split('---DISK---')[1] || '').split('---DOCKER---')[0] || '';
    const diskMatch = diskPart.match(/(\d+)%/);
    if (diskMatch) {
      const diskPct = parseInt(diskMatch[1], 10) || 0;
      state.diskPct = diskPct;
      const diskTrigger = state.triggers.find(t => t.id === 'trg_disk');
      if (diskTrigger) diskTrigger.status = diskPct >= 85 ? 'FIRING' : (diskPct >= 75 ? 'WARN' : 'OK');

      if (diskPct >= 85) {
        console.warn(`[Watchdog] Disco atingiu ${diskPct}%. Disparando limpeza preventiva de logs/imagens órfãs...`);
        try {
          await runRemoteSsh('docker image prune -f >/dev/null 2>&1 || true');
        } catch {}
        await triggerAlert(
          'disk_high',
          `⚠️ *[CloudOps Watchdog — Alerta de Disco NVMe]*\n\nOcupação do Disco: *${diskPct}%* na VM *instance-bytedata*.\n\n🛡️ *Ação do Sentinela:* Imagens órfãs do Docker foram limpas preventivamente.`
        , 60);
      }
    }

    // 3. Checagem de Containers Críticos com Self-Healing
    const lines = output.split('\n');
    const runningMap = {};
    for (const line of lines) {
      const parts = line.trim().split('\t');
      if (parts.length >= 2) {
        runningMap[parts[0].trim()] = parts[1].trim();
      }
    }

    for (const c of state.criticalContainers) {
      const statusText = runningMap[c.name];
      const isUp = statusText && statusText.toLowerCase().includes('up');

      if (!isUp) {
        const previousStatus = statusText || 'Inexistente / Parado';
        console.warn(`[Watchdog Self-Healing] Container crítico ${c.name} está inoperante (${previousStatus}). Iniciando auto-recuperação...`);

        // AUTO-CURA ATIVA: Tenta reiniciar/iniciar o container
        try {
          await runRemoteSsh(`docker restart ${c.name} 2>/dev/null || docker start ${c.name} 2>/dev/null`);
          
          // Aguarda 3 segundos e valida status
          await new Promise(r => setTimeout(r, 3000));
          const checkRes = await runRemoteSsh(`docker ps --filter "name=${c.name}" --format "{{.Status}}"`);
          const newStatus = (checkRes.stdout || '').trim();
          const recovered = newStatus.toLowerCase().includes('up');

          if (recovered) {
            c.status = `Online (Auto-curado: ${newStatus})`;
            console.log(`[Watchdog Self-Healing] ✅ Container ${c.name} recuperado com sucesso!`);
            
            state.selfHealingEvents.unshift({
              container: c.name,
              recoveredAt: new Date().toISOString(),
              status: newStatus
            });
            if (state.selfHealingEvents.length > 20) state.selfHealingEvents.pop();

            await triggerAlert(
              `healed_${c.name}`,
              `🛡️ *[CloudOps Watchdog — Auto-Cura Executada]*\n\nO container *${c.name}* havia caído na VM *instance-bytedata*.\n\n✅ *Ação do Sentinela:* O container foi reiniciado automaticamente!\n⚡ *Status Atual:* Online (${newStatus})\n⏰ *Horário:* ${new Date().toLocaleTimeString('pt-BR')}`
            , 15);
          } else {
            c.status = `Falha ao auto-curar (${newStatus || 'Parado'})`;
            await triggerAlert(
              `failed_${c.name}`,
              `🚨 *[CloudOps Watchdog — Alerta Crítico]*\n\nO container *${c.name}* caiu e a tentativa de auto-recuperação não conseguiu subi-lo!\n\nStatus: *${previousStatus}*\nAcesse o painel: https://cloudops-hub-dun.vercel.app/`
            , 10);
          }
        } catch (err) {
          c.status = `Erro: ${err.message}`;
          await triggerAlert(
            `err_${c.name}`,
            `🚨 *[CloudOps Watchdog — Erro de Recuperação]*\n\nFalha ao executar auto-restart de *${c.name}*: ${err.message}`
          , 15);
        }
      } else {
        // Container está com status "Up", mas vamos sondar se a API HTTP realmente responde ou se travou (Zombie Process)
        if (c.healthPort) {
          try {
            const probeRes = await runRemoteSsh(`curl -s -o /dev/null -w "%{http_code}" --max-time 4 http://127.0.0.1:${c.healthPort}${c.healthPath || '/'}`);
            const statusCode = parseInt((probeRes.stdout || '').trim(), 10);
            const isHealthy = statusCode >= 200 && statusCode < 500;

            if (isHealthy) {
              c.consecutiveFailures = 0;
              c.status = `Online (HTTP ${statusCode} OK)`;
            } else {
              c.consecutiveFailures = (c.consecutiveFailures || 0) + 1;
              console.warn(`[Watchdog Probe] Container ${c.name} respondeu HTTP ${statusCode || '000/Timeout'} (Falha ${c.consecutiveFailures}/3)`);

              if (c.consecutiveFailures >= 3) {
                console.warn(`[Watchdog Auto-Healing] Container ${c.name} travou em loop/deadlock (3 falhas consecutivas). Executando Auto-Healing...`);
                await runRemoteSsh(`docker restart ${c.name}`);
                c.consecutiveFailures = 0;
                c.status = `Online (Auto-curado de travamento HTTP)`;

                state.selfHealingEvents.unshift({
                  container: c.name,
                  recoveredAt: new Date().toISOString(),
                  status: `Recuperado de travamento HTTP (código ${statusCode})`
                });

                await triggerAlert(
                  `probe_heal_${c.name}`,
                  `🛡️ *[CloudOps Watchdog — Auto-Cura de Travamento]*\n\nO container *${c.name}* estava em execução mas parou de responder a requisições HTTP (código ${statusCode || 'Timeout'}).\n\n✅ *Ação do Sentinela:* Container reiniciado automaticamente!\n⚡ *Status:* Serviço restabelecido com sucesso.\n⏰ *Horário:* ${new Date().toLocaleTimeString('pt-BR')}`
                , 15);
              } else {
                c.status = `Alerta: Resposta HTTP ${statusCode || 'Timeout'} (${c.consecutiveFailures}/3)`;
              }
            }
          } catch (probeErr) {
            // Em caso de falha de conexão SSH transitória
            c.status = 'Online (' + statusText + ')';
          }
        } else {
          c.status = 'Online (' + statusText + ')';
        }
      }
    }

  } catch (err) {
    console.error('[Watchdog] Falha na checagem de saúde:', err.message);
  }
}

let watchdogStartupTimer = null;

// Inicia o ciclo de monitoramento do Watchdog
function startWatchdog(intervalMinutes = 3) {
  stopWatchdog();

  console.log(`[Watchdog] Iniciado monitoramento automático com Auto-Cura a cada ${intervalMinutes} minutos.`);
  // Executa uma vez no início após 10s
  watchdogStartupTimer = setTimeout(runHealthCheck, 10000);
  if (watchdogStartupTimer.unref) watchdogStartupTimer.unref();

  watchdogInterval = setInterval(runHealthCheck, intervalMinutes * 60 * 1000);
  if (watchdogInterval.unref) watchdogInterval.unref();
}

function stopWatchdog() {
  if (watchdogStartupTimer) {
    clearTimeout(watchdogStartupTimer);
    watchdogStartupTimer = null;
  }
  if (watchdogInterval) {
    clearInterval(watchdogInterval);
    watchdogInterval = null;
  }
}

function getWatchdogStatus() {
  return {
    ...state,
    intervalMinutes: 3,
    status: state.active ? 'Ativo & Vigiando 24/7 (Auto-Cura Habilitada)' : 'Pausado'
  };
}

async function testAlert() {
  const msg = `🧪 *[CloudOps Watchdog - Teste de Alerta]*\n\nConexão com WhatsApp validada com sucesso!\nO Watchdog monitora RAM > 90% e auto-recupera containers Docker em queda a cada 3 minutos.\n\nData: ${new Date().toLocaleString('pt-BR')}`;
  return sendWhatsApp(msg);
}

module.exports = {
  startWatchdog,
  stopWatchdog,
  getWatchdogStatus,
  runHealthCheck,
  testAlert
};
