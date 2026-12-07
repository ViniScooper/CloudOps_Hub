// ============================================================
// cloud-ops-hub-backend/src/db.js
// Conector de Dados Oficial: Oracle Autonomous Database (ORDS REST)
// ============================================================

const fs = require('fs');
const path = require('path');
const https = require('https');
const { writeJsonAtomic } = require('./storageHelper');

function getOrdsConfig() {
  return {
    host: process.env.ORDS_HOST || '',
    path: process.env.ORDS_PATH || '/ords/admin/_/sql',
    auth: process.env.ORDS_AUTH || ''
  };
}

function getDataDir() {
  const dir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  if (!fs.existsSync(dir)) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  }
  return dir;
}

function getUsersFile() {
  return path.join(getDataDir(), 'users.json');
}

function getRequestsFile() {
  return path.join(getDataDir(), 'access_requests.json');
}

function getUserServersFile() {
  return path.join(getDataDir(), 'user_servers.json');
}

function bindOracleSql(sqlText, binds = {}) {
  if (!binds || typeof binds !== 'object' || Array.isArray(binds)) return sqlText;
  return sqlText.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, (full, key) => {
    if (!Object.prototype.hasOwnProperty.call(binds, key)) return full;
    const val = binds[key];
    if (val === null || val === undefined) return 'NULL';
    if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
    if (typeof val === 'boolean') return val ? '1' : '0';
    return `'${String(val).replace(/'/g, "''")}'`;
  });
}

function convertPositionalParams(sqlText, params = []) {
  if (!Array.isArray(params) || params.length === 0) {
    return { sql: sqlText, binds: {} };
  }
  let idx = 0;
  const binds = {};
  const sql = String(sqlText).replace(/\?/g, () => {
    const key = `p${idx}`;
    binds[key] = params[idx];
    idx++;
    return `:${key}`;
  });
  return { sql, binds };
}

async function executeOracleSql(sqlText, binds = {}) {
  const ords = getOrdsConfig();
  if (!ords.host || !ords.auth) {
    return null;
  }
  const boundSql = bindOracleSql(sqlText, binds);
  return new Promise((resolve) => {
    try {
      const url = new URL(ords.path, ords.host);
      const postData = Buffer.from(boundSql, 'utf8');

      const options = {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/sql',
          'Content-Length': postData.length,
          'Authorization': `Basic ${ords.auth}`
        },
        timeout: 8000
      };

      const req = https.request(options, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              const data = JSON.parse(body);
              if (data && data.items && data.items.length > 0 && data.items[0].resultSet) {
                resolve(data.items[0].resultSet.items || []);
              } else {
                resolve(data.items || []);
              }
            } else {
              console.warn('[Oracle ATP] Resposta HTTP', res.statusCode, body.substring(0, 150));
              resolve(null);
            }
          } catch {
            resolve(null);
          }
        });
      });

      req.on('error', (err) => {
        console.warn('[Oracle ATP] Erro de rede:', err.message);
        resolve(null);
      });

      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });

      req.write(postData);
      req.end();
    } catch {
      resolve(null);
    }
  });
}

async function getUserByEmail(email) {
  if (!email) return null;
  const cleanEmail = String(email).trim().toLowerCase();

  try {
    const rows = await executeOracleSql(
      'SELECT id, name, email, password_hash, role, created_at FROM CLOUDOPS_USERS WHERE LOWER(email) = :email',
      { email: cleanEmail }
    );
    if (rows && rows.length > 0) {
      return {
        id: rows[0].id || rows[0].ID,
        name: rows[0].name || rows[0].NAME,
        email: String(rows[0].email || rows[0].EMAIL).toLowerCase(),
        password_hash: rows[0].password_hash || rows[0].PASSWORD_HASH,
        role: rows[0].role || rows[0].ROLE,
        created_at: rows[0].created_at || rows[0].CREATED_AT
      };
    }
  } catch (err) {
    console.warn('[Oracle ATP] Falha ao consultar usuário:', err.message);
  }

  const usersFile = getUsersFile();
  if (fs.existsSync(usersFile)) {
    try {
      const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
      if (Array.isArray(users)) {
        const found = users.find((u) => (u.email || '').toLowerCase() === cleanEmail);
        if (found) return found;
      }
    } catch {}
  }

  return null;
}

async function saveUser(user) {
  if (!user || !user.email) return false;
  const cleanEmail = String(user.email).trim().toLowerCase();
  const cleanName = String(user.name || '').trim();
  const cleanHash = String(user.password_hash || '');
  const cleanRole = String(user.role || 'user').trim();
  const userId = String(user.id || 'usr-' + Date.now());

  try {
    const sql = `
      MERGE INTO CLOUDOPS_USERS tgt
      USING (SELECT :id AS id, :name AS name, :email AS email, :passwordHash AS password_hash, :role AS role FROM DUAL) src
      ON (LOWER(tgt.email) = LOWER(src.email))
      WHEN MATCHED THEN
        UPDATE SET tgt.name = src.name, tgt.password_hash = src.password_hash, tgt.role = src.role
      WHEN NOT MATCHED THEN
        INSERT (id, name, email, password_hash, role) VALUES (src.id, src.name, src.email, src.password_hash, src.role)
    `;
    await executeOracleSql(sql, {
      id: userId,
      name: cleanName,
      email: cleanEmail,
      passwordHash: cleanHash,
      role: cleanRole
    });
  } catch (err) {
    console.warn('[Oracle ATP] Falha no saveUser:', err.message);
  }

  try {
    const usersFile = getUsersFile();
    let users = [];
    if (fs.existsSync(usersFile)) {
      const parsed = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
      if (Array.isArray(parsed)) users = parsed;
    }
    const idx = users.findIndex((u) => (u.email || '').toLowerCase() === cleanEmail);
    if (idx >= 0) {
      users[idx] = { ...users[idx], ...user, email: cleanEmail };
    } else {
      users.push({ ...user, email: cleanEmail });
    }
    writeJsonAtomic(usersFile, users);
    return true;
  } catch {
    return false;
  }
}

async function query(sql, params = []) {
  const rawSql = String(sql || '').trim();
  const sqlLower = rawSql.toLowerCase();
  const ords = getOrdsConfig();

  if (ords.host && ords.auth) {
    const { sql: convertedSql, binds } = convertPositionalParams(rawSql, params);
    const rows = await executeOracleSql(convertedSql, binds);
    if (rows !== null) return rows;
  }

  if (sqlLower.startsWith('select') && (sqlLower.includes('from users') || sqlLower.includes('from cloudops_users'))) {
    const usersFile = getUsersFile();
    if (fs.existsSync(usersFile)) {
      try {
        const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
        return Array.isArray(users) ? users : [];
      } catch {
        return [];
      }
    }
    return [];
  }

  if (sqlLower.startsWith('select') && sqlLower.includes('from access_requests')) {
    const reqFile = getRequestsFile();
    if (fs.existsSync(reqFile)) {
      try {
        const reqs = JSON.parse(fs.readFileSync(reqFile, 'utf8'));
        return Array.isArray(reqs) ? reqs : [];
      } catch {
        return [];
      }
    }
    return [];
  }

  if (sqlLower.startsWith('select') && sqlLower.includes('from user_servers')) {
    const srvFile = getUserServersFile();
    if (fs.existsSync(srvFile)) {
      try {
        const srvs = JSON.parse(fs.readFileSync(srvFile, 'utf8'));
        if (!Array.isArray(srvs)) return [];
        if (params && params.length > 0 && sqlLower.includes('user_id')) {
          return srvs.filter((s) => s.userId === params[0]);
        }
        return srvs;
      } catch {
        return [];
      }
    }
    return [];
  }

  throw new Error(`Unsupported db.query without ORDS configured: ${rawSql.slice(0, 80)}`);
}

async function keepAliveOracleAtp() {
  const ords = getOrdsConfig();
  if (!ords.host || !ords.auth) return false;
  try {
    console.log('[Guardião Anti-Sono] Enviando ping para o Oracle Autonomous Database...');
    const res = await executeOracleSql('SELECT 1 AS KEEP_ALIVE FROM DUAL');
    if (res) {
      console.log('✅ [Guardião Anti-Sono] Oracle Autonomous Database ativo e online! Próximo ping agendado.');
      return true;
    }
  } catch (err) {
    console.warn('[Guardião Anti-Sono] Alerta de ping:', err.message);
  }
  return false;
}

let keepAliveStartupTimeout = null;
let keepAliveInterval = null;

function startKeepAlive() {
  stopKeepAlive();
  const ords = getOrdsConfig();
  if (!ords.host || !ords.auth) return;
  keepAliveStartupTimeout = setTimeout(keepAliveOracleAtp, 5000);
  if (keepAliveStartupTimeout.unref) keepAliveStartupTimeout.unref();
  keepAliveInterval = setInterval(keepAliveOracleAtp, 12 * 60 * 60 * 1000);
  if (keepAliveInterval.unref) keepAliveInterval.unref();
}

function stopKeepAlive() {
  if (keepAliveStartupTimeout) {
    clearTimeout(keepAliveStartupTimeout);
    keepAliveStartupTimeout = null;
  }
  if (keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }
}

module.exports = {
  query,
  getUserByEmail,
  saveUser,
  executeOracleSql,
  bindOracleSql,
  keepAliveOracleAtp,
  startKeepAlive,
  stopKeepAlive
};
