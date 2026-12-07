const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// Configura variáveis de ambiente ANTES de importar qualquer módulo de src/
const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudops-test-'));

process.env.NODE_ENV = 'test';
process.env.SKIP_DOTENV = '1';
process.env.HOME = TEMP_DATA_DIR;
process.env.USERPROFILE = TEMP_DATA_DIR;
process.env.OCI_CONFIG_FILE = path.join(TEMP_DATA_DIR, '__nonexistent_oci__');
process.env.OCI_VAULT_ENABLED = 'false';
process.env.CLOUDOPS_DATA_DIR = TEMP_DATA_DIR;
process.env.CLOUDOPS_AUDIT_LOG = path.join(TEMP_DATA_DIR, 'audit_trail.log');
process.env.ORDS_HOST = '';
process.env.ORDS_AUTH = '';
process.env.VM_HOST = '192.0.2.1';
process.env.VM_SSH_KEY_PATH = path.join(TEMP_DATA_DIR, '__nonexistent_key__');
process.env.S23_SSH_KEY_PATH = path.join(TEMP_DATA_DIR, '__nonexistent_s23_key__');
process.env.WHATSAPP_PHONE = '';
process.env.WHATSAPP_APIKEY = '';
process.env.GROQ_API_KEY = '';
process.env.GEMINI_API_KEY = '';
process.env.GOOGLE_API_KEY = '';
process.env.OPENAI_API_KEY = '';
process.env.VERCEL_TOKEN = '';
process.env.VERCEL_DEPLOY_HOOK_URL = '';
process.env.RENDER_API_KEY = '';
process.env.GITHUB_TOKEN = '';
process.env.DB_PASS = '';
process.env.SMTP_HOST = '';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.JWT_SECRET = 'test_jwt_secret_' + crypto.randomBytes(24).toString('hex');
process.env.MASTER_KEY = crypto.randomBytes(32).toString('hex');
process.env.MASTER_EMAIL = 'admin@test.local';
process.env.MASTER_PASSWORD = 'TestAdminPassword#2026!';

const bcrypt = require('bcryptjs');
process.env.MASTER_PASSWORD_HASH = bcrypt.hashSync(process.env.MASTER_PASSWORD, 4);

const jwt = require('jsonwebtoken');
const { buildServer } = require('../../src/server');
const auditService = require('../../src/auditService');
const secretProvider = require('../../src/secretProvider');

function makeAdminToken(overrides = {}) {
  return jwt.sign(
    {
      id: 'usr-master-01',
      name: 'Admin Test',
      email: process.env.MASTER_EMAIL,
      role: 'admin',
      ...overrides
    },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function makeUserToken(overrides = {}) {
  return jwt.sign(
    {
      id: 'usr-regular-01',
      name: 'Regular User',
      email: 'user@test.local',
      role: 'user',
      ...overrides
    },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

async function createTestApp(opts = {}) {
  return buildServer({ logger: false, rateLimitMax: 1000, ...opts });
}

function cleanupTestEnv() {
  try {
    secretProvider.clearCache();
    auditService.clearEvents();
    fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
  } catch {}
}

module.exports = {
  TEMP_DATA_DIR,
  makeAdminToken,
  makeUserToken,
  createTestApp,
  cleanupTestEnv
};
