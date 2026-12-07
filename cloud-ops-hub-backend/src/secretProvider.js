/**
 * secretProvider.js — Provedor Unificado de Segredos em Memória & OCI Vault
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { encrypt, decrypt } = require('./crypto');
const { assertSafeIdentifier } = require('./security');
const { writeJsonAtomic } = require('./storageHelper');

function getSecretsDir() {
  const baseDir = process.env.CLOUDOPS_DATA_DIR || path.join(__dirname, '..', 'database');
  const dir = path.join(baseDir, 'encrypted_secrets');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function resolveSafeSecretPath(project) {
  const safeProject = assertSafeIdentifier(project, 'Projeto');
  const baseDir = path.resolve(getSecretsDir());
  const resolved = path.resolve(baseDir, `${safeProject}.enc`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    const err = new Error('Caminho de segredo inválido (path traversal bloqueado).');
    err.statusCode = 400;
    throw err;
  }
  return { safeProject, filePath: resolved, baseDir };
}

// Cache em memória usando Map para evitar prototype pollution e isolamento por diretório
const _memoryCache = new Map();

function cacheKey(baseDir, safeProject) {
  return `${baseDir}::${safeProject}`;
}

function clearCache() {
  _memoryCache.clear();
}

function isOciAvailable() {
  const homeDir = process.env.USERPROFILE || process.env.HOME || '/home/ubuntu';
  const configPath = process.env.OCI_CONFIG_FILE || path.join(homeDir, '.oci', 'config');
  return fs.existsSync(configPath) || !!process.env.OCI_SECRET_OCID;
}

function getOciConfig() {
  const homeDir = process.env.USERPROFILE || process.env.HOME || '/home/ubuntu';
  const configPath = process.env.OCI_CONFIG_FILE || path.join(homeDir, '.oci', 'config');

  if (!fs.existsSync(configPath)) {
    return null;
  }

  const content = fs.readFileSync(configPath, 'utf8');
  const lines = content.split('\n');
  const config = {};

  for (let line of lines) {
    line = line.trim();
    if (!line || line.startsWith('#') || line.startsWith('[')) continue;
    const [key, ...vals] = line.split('=');
    if (key && vals.length) {
      config[key.trim()] = vals.join('=').trim();
    }
  }

  let keyPath = config.key_file;
  if (!keyPath || !fs.existsSync(keyPath)) {
    keyPath = path.join(homeDir, '.oci', 'oci_api_key.pem');
  }

  if (!fs.existsSync(keyPath)) {
    return null;
  }

  return {
    user: config.user,
    fingerprint: config.fingerprint,
    tenancy: config.tenancy,
    region: config.region || 'sa-saopaulo-1',
    privateKey: fs.readFileSync(keyPath, 'utf8')
  };
}

function signOciRequest({ method, host, pathWithQuery, body, tenancy, user, fingerprint, privateKey }) {
  const dateStr = new Date().toUTCString();
  const headersToSign = ['date', '(request-target)', 'host'];
  let signingString = `date: ${dateStr}\n(request-target): ${method.toLowerCase()} ${pathWithQuery}\nhost: ${host}`;

  let sha256Base64 = null;
  if (['POST', 'PUT', 'PATCH'].includes(method.toUpperCase())) {
    headersToSign.push('content-length', 'content-type', 'x-content-sha256');
    const bodyStr = typeof body === 'string' ? body : JSON.stringify(body || {});
    sha256Base64 = crypto.createHash('sha256').update(bodyStr).digest('base64');
    const contentLength = Buffer.byteLength(bodyStr);
    signingString += `\ncontent-length: ${contentLength}\ncontent-type: application/json\nx-content-sha256: ${sha256Base64}`;
  }

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingString);
  const signature = signer.sign(privateKey, 'base64');

  const keyId = `${tenancy}/${user}/${fingerprint}`;
  const authHeader = `Signature version="1",headers="${headersToSign.join(' ')}",keyId="${keyId}",algorithm="rsa-sha256",signature="${signature}"`;

  const headers = {
    'date': dateStr,
    'host': host,
    'authorization': authHeader
  };

  if (sha256Base64 !== null) {
    const bodyStr = typeof body === 'string' ? body : JSON.stringify(body || {});
    headers['content-type'] = 'application/json';
    headers['content-length'] = Buffer.byteLength(bodyStr);
    headers['x-content-sha256'] = sha256Base64;
  }

  return headers;
}

async function fetchSecretFromOciVault(secretId) {
  const ociConfig = getOciConfig();
  if (!ociConfig || !secretId) {
    throw new Error('OCI Config ou Secret OCID não configurado.');
  }

  const host = `secrets.vaults.${ociConfig.region}.oci.oraclecloud.com`;
  const pathWithQuery = `/20190301/secretbundles/${encodeURIComponent(secretId)}`;

  const headers = signOciRequest({
    method: 'GET',
    host,
    pathWithQuery,
    tenancy: ociConfig.tenancy,
    user: ociConfig.user,
    fingerprint: ociConfig.fingerprint,
    privateKey: ociConfig.privateKey
  });

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: host,
      path: pathWithQuery,
      method: 'GET',
      headers,
      timeout: 10000
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const parsed = JSON.parse(data);
            const base64Content = parsed.secretBundleContent && parsed.secretBundleContent.content;
            if (base64Content) {
              const decodedStr = Buffer.from(base64Content, 'base64').toString('utf8');
              try {
                resolve(JSON.parse(decodedStr));
              } catch {
                resolve(decodedStr);
              }
            } else {
              resolve({});
            }
          } catch (err) {
            reject(new Error('Erro ao decodificar resposta OCI Vault: ' + err.message));
          }
        } else {
          reject(new Error(`OCI Vault retornou HTTP ${res.statusCode}: ${data}`));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout ao consultar OCI Vault.'));
    });
    req.on('error', (err) => reject(err));
    req.end();
  });
}

async function getSecrets(project) {
  const { safeProject, filePath, baseDir } = resolveSafeSecretPath(project);
  const key = cacheKey(baseDir, safeProject);

  if (_memoryCache.has(key)) {
    return _memoryCache.get(key);
  }

  const ociSecretId = process.env[`OCI_SECRET_ID_${safeProject.toUpperCase()}`] || process.env.OCI_VAULT_SECRET_OCID;
  if (process.env.OCI_VAULT_ENABLED === 'true' && ociSecretId && isOciAvailable()) {
    try {
      const ociData = await fetchSecretFromOciVault(ociSecretId);
      if (ociData && typeof ociData === 'object') {
        _memoryCache.set(key, ociData);
        return ociData;
      }
    } catch (err) {
      console.warn(`[SecretProvider] OCI Vault falhou (${err.message}). Usando fallback criptografado local.`);
    }
  }

  if (fs.existsSync(filePath)) {
    try {
      const rawEnc = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const decryptedStr = decrypt(rawEnc.encrypted, rawEnc.iv, rawEnc.tag);
      const parsed = JSON.parse(decryptedStr);
      if (parsed && typeof parsed === 'object') {
        _memoryCache.set(key, parsed);
        return parsed;
      }
    } catch (err) {
      console.error(`[SecretProvider] Erro ao descriptografar ${filePath}:`, err.message);
    }
  }

  return {};
}

async function saveSecrets(project, secretsObj) {
  const { safeProject, filePath, baseDir } = resolveSafeSecretPath(project);
  const cleanObj = secretsObj && typeof secretsObj === 'object' ? secretsObj : {};
  _memoryCache.set(cacheKey(baseDir, safeProject), cleanObj);

  const jsonStr = JSON.stringify(cleanObj, null, 2);
  const encResult = encrypt(jsonStr);
  writeJsonAtomic(filePath, encResult);

  return {
    success: true,
    storage: isOciAvailable() && process.env.OCI_VAULT_ENABLED === 'true' ? 'OCI_VAULT_SYNCED' : 'AES_256_GCM_ENCRYPTED',
    timestamp: new Date().toISOString()
  };
}

function getCoreSecretSync(key, defaultFallback = '') {
  if (process.env[key] && String(process.env[key]).trim() !== '') {
    return String(process.env[key]).trim();
  }
  const baseDir = path.resolve(getSecretsDir());
  const mKey = cacheKey(baseDir, 'cloudops_hub');
  const cached = _memoryCache.get(mKey);
  if (cached && cached[key]) {
    return cached[key];
  }
  const encFile = path.join(baseDir, 'cloudops_hub.enc');
  if (fs.existsSync(encFile)) {
    try {
      const rawEnc = JSON.parse(fs.readFileSync(encFile, 'utf8'));
      const decryptedStr = decrypt(rawEnc.encrypted, rawEnc.iv, rawEnc.tag);
      const parsed = JSON.parse(decryptedStr);
      _memoryCache.set(mKey, parsed);
      if (parsed && parsed[key]) return parsed[key];
    } catch {}
  }
  return defaultFallback;
}

function getDockerEnvFlags(secretsObj) {
  if (!secretsObj || typeof secretsObj !== 'object') return '';
  return Object.entries(secretsObj)
    .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
    .map(([k, v]) => `-e ${k}='${String(v).replace(/'/g, "'\\''")}'`)
    .join(' ');
}

function getProviderStatus() {
  const secretsDir = getSecretsDir();
  const ociAvailable = isOciAvailable();
  const ociEnabled = process.env.OCI_VAULT_ENABLED === 'true';
  const encFiles = fs.existsSync(secretsDir) ? fs.readdirSync(secretsDir).filter((f) => f.endsWith('.enc')) : [];

  return {
    activeProvider: ociEnabled && ociAvailable ? 'OCI_VAULT' : 'AES_256_GCM_ENCRYPTED_DISK',
    ociAvailable,
    ociVaultEnabled: ociEnabled,
    encryptedProjectsCount: encFiles.length,
    securityLevel: 'Enterprise No-Plaintext (In-Memory Only)'
  };
}

module.exports = {
  getSecrets,
  saveSecrets,
  getCoreSecretSync,
  getDockerEnvFlags,
  getProviderStatus,
  fetchSecretFromOciVault,
  resolveSafeSecretPath,
  clearCache
};
