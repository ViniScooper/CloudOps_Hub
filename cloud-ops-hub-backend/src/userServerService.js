const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { encrypt, decrypt } = require('./crypto');
const db = require('./db');
const { writeJsonAtomic } = require('./storageHelper');
const { assertSafePort, isBlockedTargetHost, isValidHostOrDomain } = require('./security');

function getServersFile() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  return path.join(baseDir, 'user_servers.json');
}

function loadServersJson() {
  const file = getServersFile();
  try {
    if (fs.existsSync(file)) {
      const data = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(data);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (err) {
    console.error('Erro ao ler user_servers.json:', err.message);
  }
  return [];
}

function saveServersJson(list) {
  try {
    writeJsonAtomic(getServersFile(), list);
  } catch (err) {
    console.error('Erro ao salvar user_servers.json:', err.message);
  }
}

async function addServer({ userId, name, ip, port, user = 'ubuntu', privateKey, provider = 'VPS / Nuvem Própria' }) {
  if (!userId || typeof ip !== 'string' || typeof privateKey !== 'string') {
    const err = new Error('Usuário, IP e chave SSH são obrigatórios.');
    err.statusCode = 400;
    throw err;
  }

  const cleanIp = ip.trim();
  const cleanKey = privateKey.trim();
  if (!cleanIp || !cleanKey) {
    const err = new Error('Usuário, IP e chave SSH são obrigatórios.');
    err.statusCode = 400;
    throw err;
  }

  if (!isValidHostOrDomain(cleanIp)) {
    const err = new Error('Endereço IP ou domínio inválido.');
    err.statusCode = 400;
    throw err;
  }

  if (await isBlockedTargetHost(cleanIp)) {
    const err = new Error('Endereço IP/host não permitido para servidor de usuário (infraestrutura interna, loopback ou privado).');
    err.statusCode = 400;
    throw err;
  }

  const safePort = assertSafePort(port === undefined ? 22 : port);
  if (user !== undefined && user !== null && typeof user !== 'string') {
    const err = new Error('Nome de usuário SSH inválido.');
    err.statusCode = 400;
    throw err;
  }
  const cleanUser = String(user || 'ubuntu').trim();
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(cleanUser)) {
    const err = new Error('Nome de usuário SSH inválido.');
    err.statusCode = 400;
    throw err;
  }

  const cleanName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : `Servidor (${cleanIp})`;
  const serverId = 'srv-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');

  const encryptedPayload = encrypt(cleanKey);

  const serverRecord = {
    id: serverId,
    userId,
    name: cleanName,
    ip: cleanIp,
    port: safePort,
    user: cleanUser,
    provider: String(provider || 'VPS / Nuvem Própria').trim(),
    status: 'Conectado',
    encryptedKey: encryptedPayload.encrypted,
    iv: encryptedPayload.iv,
    tag: encryptedPayload.tag,
    createdAt: new Date().toISOString()
  };

  // Sincronização opcional com Oracle ATP (ORDS)
  try {
    await db.executeOracleSql(
      `MERGE INTO user_servers tgt
       USING (SELECT :id AS id, :userId AS user_id, :name AS name, :ip AS ip, :port AS port, :sshUser AS ssh_user, :provider AS provider, :encKey AS encrypted_key, :iv AS iv, :tag AS tag FROM DUAL) src
       ON (tgt.id = src.id)
       WHEN NOT MATCHED THEN
         INSERT (id, user_id, name, ip, port, ssh_user, provider, encrypted_key, iv, tag)
         VALUES (src.id, src.user_id, src.name, src.ip, src.port, src.ssh_user, src.provider, src.encrypted_key, src.iv, src.tag)`,
      {
        id: serverId,
        userId,
        name: cleanName,
        ip: cleanIp,
        port: safePort,
        sshUser: cleanUser,
        provider: serverRecord.provider,
        encKey: encryptedPayload.encrypted,
        iv: encryptedPayload.iv,
        tag: encryptedPayload.tag
      }
    );
  } catch (err) {
    console.warn('[UserServerService] Aviso ao persistir no Oracle ATP (usando JSON):', err.message);
  }

  const list = loadServersJson();
  list.push(serverRecord);
  saveServersJson(list);

  return {
    id: serverId,
    name: cleanName,
    ip: cleanIp,
    port: safePort,
    user: cleanUser,
    provider: serverRecord.provider,
    status: 'Conectado',
    createdAt: serverRecord.createdAt
  };
}

async function listUserServers(userId) {
  if (!userId) return [];

  const list = loadServersJson();
  const mapped = list
    .filter((s) => s.userId === userId)
    .map((s) => ({
      id: s.id,
      name: s.name,
      ip: s.ip,
      port: s.port,
      user: s.user,
      provider: s.provider,
      status: s.status || 'Configured',
      createdAt: s.createdAt
    }));

  if (mapped.length > 0) return mapped;

  try {
    const rows = await db.executeOracleSql(
      'SELECT id, name, ip, port, ssh_user, provider, created_at FROM user_servers WHERE user_id = :userId ORDER BY created_at DESC',
      { userId }
    );
    if (Array.isArray(rows) && rows.length > 0) {
      return rows.map((r) => ({
        id: r.id || r.ID,
        name: r.name || r.NAME,
        ip: r.ip || r.IP,
        port: r.port || r.PORT || 22,
        user: r.ssh_user || r.SSH_USER || r.user || 'ubuntu',
        provider: r.provider || r.PROVIDER,
        status: 'Configured',
        createdAt: r.created_at || r.CREATED_AT
      }));
    }
  } catch {}

  return [];
}

function getUserServerById(userId, serverId) {
  if (!userId || !serverId) return null;
  const list = loadServersJson();
  const found = list.find((s) => s.id === serverId && s.userId === userId);
  if (!found) return null;
  return {
    id: found.id,
    userId: found.userId,
    name: found.name,
    ip: found.ip,
    port: Number(found.port) || 22,
    user: found.user || 'ubuntu',
    provider: found.provider,
    createdAt: found.createdAt
  };
}

async function deleteUserServer(userId, serverId) {
  const list = loadServersJson();
  const existing = list.find((s) => s.id === serverId);
  if (!existing) {
    return {
      success: false,
      deleted: false,
      statusCode: 404,
      error: 'Servidor não encontrado.'
    };
  }
  if (existing.userId !== userId) {
    return {
      success: false,
      deleted: false,
      statusCode: 403,
      error: 'Permissão negada para remover servidor de outro usuário.'
    };
  }

  try {
    await db.executeOracleSql(
      'DELETE FROM user_servers WHERE id = :serverId AND user_id = :userId',
      { serverId, userId }
    );
  } catch {}

  const updated = list.filter((s) => !(s.id === serverId && s.userId === userId));
  saveServersJson(updated);

  return { success: true, deleted: updated.length < list.length };
}

function getDecryptedServerKey(serverId, userId) {
  if (!serverId) return null;
  const list = loadServersJson();
  const found = list.find((s) => s.id === serverId && (userId ? s.userId === userId : true));
  if (!found || !found.encryptedKey) return null;

  try {
    return decrypt(found.encryptedKey, found.iv, found.tag);
  } catch (err) {
    console.error('Falha ao descriptografar chave SSH do servidor:', err.message);
    return null;
  }
}

module.exports = {
  addServer,
  listUserServers,
  getUserServerById,
  deleteUserServer,
  getDecryptedServerKey
};
