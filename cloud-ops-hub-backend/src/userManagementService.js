const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const https = require('https');
const db = require('./db');
const emailService = require('./emailService');
const { writeJsonAtomic } = require('./storageHelper');
const { getCoreSecretSync } = require('./secretProvider');

function getRequestsFile() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  return path.join(baseDir, 'access_requests.json');
}

function getUsersFile() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  return path.join(baseDir, 'users.json');
}

function sendCallMeBotPing(phone, apiKey, text) {
  if (!phone || !apiKey) return;
  const encodedText = encodeURIComponent(text);
  const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}&text=${encodedText}&apikey=${encodeURIComponent(apiKey)}`;
  try {
    const req = https.get(url, { timeout: 8000 }, (res) => {
      res.resume();
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => {});
  } catch {}
}

async function getAccessRequests() {
  const requests = [];
  const seenIds = new Set();
  const requestsFile = getRequestsFile();

  try {
    if (fs.existsSync(requestsFile)) {
      const jsonRequests = JSON.parse(fs.readFileSync(requestsFile, 'utf8'));
      if (Array.isArray(jsonRequests)) {
        for (const r of jsonRequests) {
          if (!seenIds.has(r.id)) {
            seenIds.add(r.id);
            requests.push({
              id: r.id,
              name: r.name,
              email: r.email,
              note: r.note || 'Solicitação de acesso ao CloudOps Hub',
              status: r.status || 'pending',
              requested_at: r.requested_at || r.requestedAt || new Date().toISOString(),
              requestedAt: r.requestedAt || r.requested_at || new Date().toISOString(),
              approvedAt: r.approvedAt,
              project: 'CloudOps Hub'
            });
          }
        }
      }
    }
  } catch (err) {
    console.error('Erro ao ler access_requests.json:', err.message);
  }

  try {
    const dbRequests = await db.executeOracleSql(
      'SELECT id, name, email, note, status, requested_at FROM access_requests ORDER BY requested_at DESC'
    );
    if (Array.isArray(dbRequests) && dbRequests.length > 0) {
      for (const r of dbRequests) {
        const rid = r.id || r.ID;
        if (rid && !seenIds.has(rid)) {
          seenIds.add(rid);
          const reqAt = r.requested_at || r.REQUESTED_AT || new Date().toISOString();
          requests.push({
            id: rid,
            name: r.name || r.NAME,
            email: r.email || r.EMAIL,
            note: r.note || r.NOTE || 'Solicitação de acesso ao CloudOps Hub',
            status: r.status || r.STATUS || 'pending',
            requested_at: reqAt,
            requestedAt: reqAt,
            project: 'CloudOps Hub'
          });
        }
      }
    }
  } catch {}

  requests.sort((a, b) => {
    const da = new Date(a.requested_at || a.requestedAt || 0).getTime();
    const dbTime = new Date(b.requested_at || b.requestedAt || 0).getTime();
    return dbTime - da;
  });

  return requests;
}

function saveRequestsToJson(requests) {
  try {
    writeJsonAtomic(getRequestsFile(), requests);
  } catch (err) {
    console.error('Erro ao gravar access_requests.json:', err.message);
  }
}

async function createAccessRequest({ name, email, note, clientIp }) {
  if (!name || !email) {
    const err = new Error('Nome e e-mail são obrigatórios.');
    err.statusCode = 400;
    throw err;
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const cleanName = String(name).trim();
  const cleanNote = note ? String(note).trim() : 'Solicitação de acesso ao CloudOps Hub';
  const requestsFile = getRequestsFile();

  let requests = [];
  try {
    if (fs.existsSync(requestsFile)) {
      const parsed = JSON.parse(fs.readFileSync(requestsFile, 'utf8'));
      if (Array.isArray(parsed)) requests = parsed;
    }
  } catch {}

  const existingIdx = requests.findIndex((r) => (r.email || '').toLowerCase() === cleanEmail);
  const now = new Date().toISOString();
  let item;

  if (existingIdx >= 0) {
    item = {
      ...requests[existingIdx],
      name: cleanName,
      note: cleanNote,
      status: 'pending',
      requested_at: now,
      requestedAt: now,
      ip: clientIp || requests[existingIdx].ip || '127.0.0.1'
    };
    requests[existingIdx] = item;
  } else {
    item = {
      id: 'req-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex'),
      name: cleanName,
      email: cleanEmail,
      note: cleanNote,
      status: 'pending',
      requested_at: now,
      requestedAt: now,
      ip: clientIp || '127.0.0.1',
      project: 'CloudOps Hub'
    };
    requests.unshift(item);
  }

  saveRequestsToJson(requests);

  try {
    await db.executeOracleSql(
      `MERGE INTO access_requests r USING (SELECT :id as id, :name as name, :email as email, :note as note, :status as status FROM dual) val
       ON (lower(r.email) = lower(val.email))
       WHEN MATCHED THEN UPDATE SET r.name = val.name, r.note = val.note, r.status = val.status, r.requested_at = CURRENT_TIMESTAMP
       WHEN NOT MATCHED THEN INSERT (id, name, email, note, status, requested_at) VALUES (val.id, val.name, val.email, val.note, val.status, CURRENT_TIMESTAMP)`,
      { id: item.id, name: cleanName, email: cleanEmail, note: cleanNote, status: 'pending' }
    );
  } catch {}

  try {
    const phone = getCoreSecretSync('WHATSAPP_PHONE', '');
    const apiKey = getCoreSecretSync('WHATSAPP_APIKEY', '');
    if (phone && apiKey) {
      const appUrl = process.env.APP_URL || 'https://cloudopshub.com.br/';
      sendCallMeBotPing(
        phone,
        apiKey,
        `🔔 *CloudOps Hub - Nova Solicitação de Acesso!*\n\n` +
        `👤 *Nome:* ${cleanName}\n` +
        `✉️ *E-mail:* ${cleanEmail}\n` +
        `📝 *Nota:* ${cleanNote}\n\n` +
        `🔗 *Acesse para Aprovar:* ${appUrl}`
      );
    }
  } catch {}

  return item;
}

async function approveRequest(param) {
  let requestId = typeof param === 'string' ? param : (param?.requestId || param?.id);
  let email = typeof param === 'object' ? param?.email : null;
  let name = typeof param === 'object' ? param?.name : null;

  if (!requestId && !email) {
    const err = new Error('ID da solicitação ou e-mail são obrigatórios.');
    err.statusCode = 400;
    throw err;
  }

  const allReqs = await getAccessRequests();
  const existing = allReqs.find((r) => r.id === requestId || (email && r.email && r.email.toLowerCase() === String(email).toLowerCase()));
  if (existing) {
    if (!requestId) requestId = existing.id;
    if (!email) email = existing.email;
    if (!name) name = existing.name;
  }

  if (!email) {
    const err = new Error('E-mail da solicitação não encontrado.');
    err.statusCode = 404;
    throw err;
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const cleanName = name ? String(name).trim() : cleanEmail.split('@')[0];

  const randomSuffix = crypto.randomBytes(6).toString('hex').toUpperCase();
  const tempPassword = `CloudOps#${randomSuffix}!`;
  const passwordHash = await bcrypt.hash(tempPassword, 10);
  const userId = 'usr-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');

  const saved = await db.saveUser({
    id: userId,
    name: cleanName,
    email: cleanEmail,
    password_hash: passwordHash,
    role: 'user'
  });
  if (!saved) {
    throw new Error('Falha ao persistir usuário aprovado.');
  }

  const requestsFile = getRequestsFile();
  try {
    let hubReqs = [];
    if (fs.existsSync(requestsFile)) {
      try { hubReqs = JSON.parse(fs.readFileSync(requestsFile, 'utf8')); } catch {}
    }
    const updated = (Array.isArray(hubReqs) ? hubReqs : []).map((r) => {
      if (r.id === requestId || (r.email && r.email.toLowerCase() === cleanEmail)) {
        return { ...r, status: 'approved', approvedAt: new Date().toISOString(), tempPasswordGiven: true };
      }
      return r;
    });
    saveRequestsToJson(updated);

    db.executeOracleSql('UPDATE access_requests SET status = :status WHERE id = :id', { status: 'approved', id: requestId }).catch(() => {});
  } catch (err) {
    console.warn('[UserManagement] Erro ao atualizar status da requisição:', err.message);
  }

  if (typeof emailService.sendWelcomeCredentialsEmail === 'function') {
    emailService.sendWelcomeCredentialsEmail({
      name: cleanName,
      email: cleanEmail,
      tempPassword
    }).catch((err) => console.warn('[UserManagement] Falha ao enviar email:', err.message));
  }

  // Hoisted fora do condicional de CallMeBot para nunca causar ReferenceError
  const appUrl = process.env.APP_URL || 'https://cloudopshub.com.br/';
  const phone = getCoreSecretSync('WHATSAPP_PHONE', '');
  const apiKey = getCoreSecretSync('WHATSAPP_APIKEY', '');
  if (phone && apiKey) {
    // Nunca inclui a senha temporária na query string da URL do CallMeBot
    sendCallMeBotPing(
      phone,
      apiKey,
      `✅ *CloudOps Hub - Acesso Aprovado!*\n\n` +
      `👤 *Usuário:* ${cleanName}\n` +
      `✉️ *E-mail:* ${cleanEmail}\n` +
      `🔑 *Senha Temporária:* Gerada e enviada por e-mail / exibida no console\n\n` +
      `🔗 *Link do Console:* ${appUrl}\n\n` +
      `_O usuário já pode fazer login no CloudOps Hub._`
    );
  }

  return {
    success: true,
    message: `Acesso aprovado com sucesso para ${cleanName} no CloudOps Hub!`,
    user: {
      id: userId,
      name: cleanName,
      email: cleanEmail,
      tempPassword,
      appUrl
    }
  };
}

async function rejectRequest(param) {
  const requestId = typeof param === 'string' ? param : (param?.requestId || param?.id);
  const reason = (typeof param === 'object' && param?.reason) ? param.reason : 'Recusado pelo administrador';

  if (!requestId) {
    return { success: false, error: 'ID da solicitação é obrigatório.' };
  }

  const requestsFile = getRequestsFile();
  try {
    if (fs.existsSync(requestsFile)) {
      const hubReqs = JSON.parse(fs.readFileSync(requestsFile, 'utf8'));
      const updated = (Array.isArray(hubReqs) ? hubReqs : []).map((r) => {
        if (r.id === requestId) {
          return { ...r, status: 'rejected', rejectionReason: reason };
        }
        return r;
      });
      saveRequestsToJson(updated);
    }
    db.executeOracleSql('UPDATE access_requests SET status = :status WHERE id = :id', { status: 'rejected', id: requestId }).catch(() => {});
  } catch (err) {
    console.warn('[UserManagement] Erro ao rejeitar solicitação:', err.message);
  }

  return { success: true, message: 'Solicitação rejeitada com sucesso.' };
}

async function listRegisteredUsers() {
  const users = [];
  const seenEmails = new Set();
  const masterEmail = (process.env.MASTER_EMAIL || 'vviniciuslourenco@gmail.com').trim().toLowerCase();

  users.push({
    id: 'usr-master-01',
    name: 'Vinicius Lourenco (Master)',
    email: masterEmail,
    role: 'master',
    status: 'Ativo',
    system: 'CloudOps Hub',
    createdAt: '2026-09-22T00:00:00.000Z'
  });
  seenEmails.add(masterEmail);

  try {
    const rows = await db.query('SELECT id, name, email, role, created_at FROM users');
    if (Array.isArray(rows)) {
      for (const r of rows) {
        const email = (r.email || '').toLowerCase();
        if (email && !seenEmails.has(email)) {
          seenEmails.add(email);
          users.push({
            id: r.id || ('usr-' + Date.now()),
            name: r.name || email.split('@')[0],
            email: r.email,
            role: r.role || 'user',
            status: 'Ativo',
            system: 'CloudOps Hub (Oracle Cloud)',
            createdAt: r.created_at || r.createdAt || new Date().toISOString()
          });
        }
      }
    }
  } catch {}

  const usersFile = getUsersFile();
  if (fs.existsSync(usersFile)) {
    try {
      const jsonList = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
      if (Array.isArray(jsonList)) {
        for (const u of jsonList) {
          const email = (u.email || '').toLowerCase();
          if (email && !seenEmails.has(email)) {
            seenEmails.add(email);
            users.push({
              id: u.id,
              name: u.name,
              email: u.email,
              role: u.role || 'user',
              status: 'Ativo',
              system: 'CloudOps Hub',
              createdAt: u.createdAt
            });
          }
        }
      }
    } catch {}
  }

  return users;
}

module.exports = {
  getAccessRequests,
  getPendingRequests: getAccessRequests,
  createAccessRequest,
  approveRequest,
  rejectRequest,
  listRegisteredUsers,
  getAllUsers: listRegisteredUsers
};
