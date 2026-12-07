/**
 * security.js — Módulo Central de Sanitização, Validação de Rede/SSRF e Proteção contra Command Injection
 */

const net = require('net');
const dns = require('dns');

const DANGEROUS_PATTERNS = [
  /rm\s+.*(?:-rf|-fr|--no-preserve-root).*\s+(?:\/\*?|~|\$HOME)(?=\s|$|[;&|\r\n])/i,
  /(?:^|[;&|\n]\s*)(?:\/bin\/)?rm\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*[rf][a-zA-Z]*\s+(?:\/\*?|~|\$HOME)(?=\s|$|[;&|\r\n])/im,
  /rm\s+(?:-[a-zA-Z]*f[a-zA-Z]*\s+)?(?:\/\*?|~|\$HOME)(?=\s|$|[;&|\r\n])/i,
  />\s*\/dev\/sd[a-z]/i,
  /mkfs(\.[a-z0-9]+)?\s+/i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  /chmod\s+(-[a-zA-Z]*R[a-zA-Z]*\s+)?(777|000)\s+\//i,
  /chown\s+.*-R\s+.*\s+\//i,
  /dd\s+if=.*of=\/dev\//i,
  />\s*\/etc\/(passwd|shadow|sudoers)/i,
  /\b(shutdown|reboot|halt|poweroff|init\s+[06])\b/i
];

const SECRET_EXFIL_PATTERNS = [
  /(^|[\s/'"])\.env(\.[a-zA-Z0-9_-]+)?\b/i,
  /encrypted_secrets/i,
  /\bid_rsa(?:_[a-zA-Z0-9-]+)*(?!\.pub)\b/i,
  /\bid_ed25519(?:_[a-zA-Z0-9-]+)*(?!\.pub)\b/i,
  /\busers\.json\b/i,
  /\buser_servers\.json\b/i,
  /\b(MASTER_KEY|JWT_SECRET|ORDS_AUTH)\b/,
  /\/proc\/[^/\s]+\/environ/i
];

const INTERACTIVE_BLOCKED_PATTERNS = [
  /`/,
  /\$\(/,
  /\b(eval|bash\s+-c|sh\s+-c|zsh\s+-c|python3?\s+-c|node\s+-e|perl\s+-e|ruby\s+-e)\b/i,
  /\/dev\/(tcp|udp)\//i,
  /\b(nc|ncat|netcat)\b.*\s+-e\b/i,
  /\bmkfifo\b/i,
  /\|\s*(?:ba|z|da)?sh\b/i
];

function validationError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function shellQuote(value) {
  return "'" + String(value ?? '').replace(/'/g, "'\\''") + "'";
}

function assertSafeIdentifier(val, label = 'Identificador') {
  if (typeof val !== 'string') {
    throw validationError(`${label} inválido.`);
  }
  const clean = val.trim();
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(clean) || clean === '__proto__' || clean === 'constructor' || clean === 'prototype') {
    throw validationError(`${label} inválido: use apenas letras, números, hífen ou underscore.`);
  }
  return clean;
}

function assertSafeServiceName(val) {
  if (typeof val !== 'string') {
    throw validationError('Nome de serviço inválido.');
  }
  const clean = val.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(clean)) {
    throw validationError('Nome de serviço inválido.');
  }
  return clean;
}

function assertSafeBranchName(branch) {
  if (typeof branch !== 'string') {
    throw validationError('Nome de branch inválido.');
  }
  const clean = branch.trim();
  if (
    !/^[a-zA-Z0-9._/-]{1,128}$/.test(clean) ||
    clean.includes('..') ||
    clean.startsWith('-') ||
    clean.startsWith('/') ||
    clean.endsWith('/') ||
    clean.endsWith('.lock')
  ) {
    throw validationError('Nome de branch inválido.');
  }
  return clean;
}

function assertSafeDomain(domain) {
  if (typeof domain !== 'string') {
    throw validationError('Domínio inválido.');
  }
  const clean = domain.trim().toLowerCase();
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(clean)) {
    throw validationError('Domínio inválido.');
  }
  return clean;
}

function assertSafePort(port) {
  if (typeof port === 'boolean' || port === null || (typeof port === 'string' && !port.trim())) {
    throw validationError('Porta inválida (deve ser um inteiro entre 1 e 65535).');
  }
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw validationError('Porta inválida (deve ser um inteiro entre 1 e 65535).');
  }
  return n;
}

function assertSafeRepoUrl(repoUrl) {
  if (typeof repoUrl !== 'string') {
    throw validationError('URL do repositório inválida.');
  }
  const clean = repoUrl.trim();
  if (!clean || clean.startsWith('-') || /[\s'"`$\\;|&<>]/.test(clean)) {
    throw validationError('URL do repositório contém caracteres inválidos.');
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw validationError('URL do repositório inválida.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw validationError('Apenas URLs HTTPS públicas sem credenciais embutidas são permitidas.');
  }
  const allowedHosts = new Set(['github.com', 'gitlab.com', 'bitbucket.org']);
  if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
    throw validationError('Host de repositório não permitido (permitidos: github.com, gitlab.com, bitbucket.org).');
  }
  if (!/^\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?:\.git)?$/.test(parsed.pathname)) {
    throw validationError('Caminho do repositório Git inválido.');
  }
  return clean;
}

/**
 * Sanitiza e valida se um comando bash é seguro para execução remota via SSH.
 * @param {string} command
 * @param {{ mode?: 'internal' | 'user' | 'interactive' }} [options]
 * @returns {{ safe: boolean, error?: string }}
 */
function sanitizeBashCommand(command, options = {}) {
  const mode = options.mode || 'internal';
  if (!command || typeof command !== 'string') {
    return { safe: false, error: 'Comando inválido ou vazio.' };
  }
  if (command.length > 4096) {
    return { safe: false, error: 'Comando excede o limite máximo de 4096 caracteres.' };
  }
  if (/[\0\r]/.test(command)) {
    return { safe: false, error: 'Comando contém caracteres de controle proibidos.' };
  }

  const trimmed = command.trim();
  if (!trimmed) {
    return { safe: false, error: 'Comando inválido ou vazio.' };
  }

  // Normaliza aspas/escapes simples para detectar obfuscações como r'm' -rf /
  const deobfuscated = trimmed.replace(/['"\\]/g, '');

  for (const candidate of [trimmed, deobfuscated]) {
    for (const pattern of DANGEROUS_PATTERNS) {
      if (pattern.test(candidate)) {
        return {
          safe: false,
          error: 'Comando bloqueado pela política de segurança (Padrão destrutivo detectado).'
        };
      }
    }
    for (const pattern of SECRET_EXFIL_PATTERNS) {
      if (pattern.test(candidate)) {
        return {
          safe: false,
          error: 'Comando bloqueado pela política de segurança (Acesso direto a segredos proibido).'
        };
      }
    }
  }

  if (mode === 'user' || mode === 'interactive') {
    for (const pattern of INTERACTIVE_BLOCKED_PATTERNS) {
      if (pattern.test(trimmed) || pattern.test(deobfuscated)) {
        return {
          safe: false,
          error: 'Comando bloqueado pela política de segurança do terminal interativo.'
        };
      }
    }
  }

  return { safe: true };
}

function extractClientIp(request) {
  if (!request) return '127.0.0.1';
  const xForwardedFor = request.headers['x-forwarded-for'];
  if (xForwardedFor) {
    return xForwardedFor.split(',')[0].trim();
  }
  return request.headers['x-real-ip'] || request.ip || (request.socket && request.socket.remoteAddress) || '127.0.0.1';
}

function normalizeHost(rawHost) {
  if (!rawHost || typeof rawHost !== 'string') return '';
  let clean = rawHost.trim().toLowerCase();
  if (!clean) return '';
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  // Remove zone ID IPv6 (ex: fe80::1%eth0)
  const pctIdx = clean.indexOf('%');
  if (pctIdx !== -1) {
    clean = clean.slice(0, pctIdx);
  }
  if (!clean || /[\s/@?#\\]/.test(clean)) return '';

  // Usa WHATWG URL parser para normalizar octal/hex/integer/shorthand IPv4 (ex: 127.1, 0177.0.0.1, 2130706433)
  if (!clean.includes(':')) {
    try {
      const parsed = new URL(`http://${clean}`);
      if (parsed.hostname) return parsed.hostname.toLowerCase();
    } catch {
      return clean;
    }
  }
  return clean;
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + (parts[3] >>> 0);
}

function inCidr4(ipInt, baseStr, prefixLen) {
  const baseInt = ipv4ToInt(baseStr);
  if (baseInt === null || ipInt === null) return false;
  const mask = prefixLen === 0 ? 0 : ((0xffffffff << (32 - prefixLen)) >>> 0);
  return (ipInt & mask) === (baseInt & mask);
}

function extractMappedIpv4(ipv6) {
  const lower = ipv6.toLowerCase();
  if (!lower.startsWith('::ffff:')) return null;
  const tail = lower.slice(7);
  if (net.isIPv4(tail)) return tail;
  const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

function isMasterInfraIp(ip) {
  const masterSet = new Set(['137.131.185.243', '137.131.187.54']);
  if (process.env.VM_HOST) {
    const normVm = normalizeHost(process.env.VM_HOST);
    if (normVm) masterSet.add(normVm);
  }
  return masterSet.has(ip);
}

function isBlockedIp(rawIp) {
  const norm = normalizeHost(rawIp);
  if (!norm) return true;

  const ipType = net.isIP(norm);
  if (ipType === 4) {
    if (isMasterInfraIp(norm)) return true;
    const ipInt = ipv4ToInt(norm);
    return (
      inCidr4(ipInt, '0.0.0.0', 8) ||
      inCidr4(ipInt, '10.0.0.0', 8) ||
      inCidr4(ipInt, '100.64.0.0', 10) ||
      inCidr4(ipInt, '127.0.0.0', 8) ||
      inCidr4(ipInt, '169.254.0.0', 16) ||
      inCidr4(ipInt, '172.16.0.0', 12) ||
      inCidr4(ipInt, '192.168.0.0', 16) ||
      inCidr4(ipInt, '224.0.0.0', 4) ||
      inCidr4(ipInt, '240.0.0.0', 4)
    );
  }

  if (ipType === 6) {
    if (norm === '::' || norm === '::1') return true;
    const mapped4 = extractMappedIpv4(norm);
    if (mapped4) return isBlockedIp(mapped4);
    const firstWord = parseInt(norm.split(':')[0] || '0', 16);
    if (Number.isFinite(firstWord)) {
      // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast)
      if ((firstWord & 0xfe00) === 0xfc00) return true;
      if ((firstWord & 0xffc0) === 0xfe80) return true;
      if ((firstWord & 0xff00) === 0xff00) return true;
    }
    return false;
  }

  return false;
}

function isLoopbackHost(rawHost) {
  const norm = normalizeHost(rawHost);
  if (!norm) return false;
  if (norm === 'localhost' || norm.endsWith('.localhost')) return true;
  if (norm === '::1' || norm === '::') return true;
  const ipType = net.isIP(norm);
  if (ipType === 4) {
    const ipInt = ipv4ToInt(norm);
    return inCidr4(ipInt, '127.0.0.0', 8) || inCidr4(ipInt, '0.0.0.0', 8);
  }
  if (ipType === 6) {
    const mapped4 = extractMappedIpv4(norm);
    if (mapped4) {
      const ipInt = ipv4ToInt(mapped4);
      return inCidr4(ipInt, '127.0.0.0', 8) || inCidr4(ipInt, '0.0.0.0', 8);
    }
  }
  return false;
}

function isBlockedHostnameLiteral(norm) {
  if (!norm) return true;
  if (
    norm === 'localhost' ||
    norm.endsWith('.localhost') ||
    norm.endsWith('.local') ||
    norm.endsWith('.internal') ||
    norm === 'metadata.google.internal'
  ) {
    return true;
  }
  if (process.env.VM_HOST && norm === normalizeHost(process.env.VM_HOST)) {
    return true;
  }
  return false;
}

async function isBlockedTargetHost(rawHost, { resolveDns = true } = {}) {
  const norm = normalizeHost(rawHost);
  if (!norm) return true;
  if (isBlockedHostnameLiteral(norm)) return true;

  const ipType = net.isIP(norm);
  if (ipType !== 0) {
    return isBlockedIp(norm);
  }

  if (!resolveDns) return false;

  try {
    const lookupPromise = dns.promises.lookup(norm, { all: true });
    const timeoutPromise = new Promise((_, reject) => {
      const t = setTimeout(() => reject(new Error('DNS lookup timeout')), 1500);
      if (t.unref) t.unref();
    });
    const entries = await Promise.race([lookupPromise, timeoutPromise]);
    if (!Array.isArray(entries) || entries.length === 0) return true;
    return entries.some((entry) => isBlockedIp(entry.address));
  } catch {
    return true;
  }
}

async function assertSafeExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw validationError('URL de destino é obrigatória.');
  }
  const clean = rawUrl.trim();
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw validationError('URL de destino inválida.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw validationError('Apenas URLs HTTP/HTTPS são permitidas.');
  }
  if (parsed.username || parsed.password) {
    throw validationError('URLs com credenciais embutidas não são permitidas.');
  }
  const blocked = await isBlockedTargetHost(parsed.hostname);
  if (blocked) {
    throw validationError('URL bloqueada pela política anti-SSRF (endereço interno/privado/loopback/metadata).');
  }
  return parsed.toString();
}

function isValidHostAddress(ip) {
  if (!ip || typeof ip !== 'string') return false;
  const norm = normalizeHost(ip);
  if (!norm) return false;
  if (norm === 'localhost') return true;
  return net.isIP(norm) !== 0;
}

function isValidHostOrDomain(rawHost) {
  if (!rawHost || typeof rawHost !== 'string') return false;
  const norm = normalizeHost(rawHost);
  if (!norm) return false;
  if (net.isIP(norm) !== 0) return true;
  if (norm === 'localhost') return true;
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(norm);
}

function maskSensitiveData(text) {
  if (!text || typeof text !== 'string') return text;
  return text
    .replace(/(MYSQL_PWD=["']?)([^"'\s]+)(["']?)/gi, '$1[REDACTED_DB_PASS]$3')
    .replace(/(-p)([^\s"']+)/g, '$1[REDACTED_PASS]')
    .replace(/(apikey=)([^&\s]+)/gi, '$1[REDACTED_APIKEY]')
    .replace(/(Authorization:\s*(?:Basic|Bearer)\s+)([^\s"']+)/gi, '$1[REDACTED_TOKEN]')
    .replace(/(gsk_[a-zA-Z0-9]{20,})/g, '[REDACTED_GROQ_KEY]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_SSH_PRIVATE_KEY]');
}

module.exports = {
  sanitizeBashCommand,
  extractClientIp,
  isValidHostAddress,
  isValidHostOrDomain,
  maskSensitiveData,
  shellQuote,
  assertSafeIdentifier,
  assertSafeServiceName,
  assertSafeBranchName,
  assertSafeDomain,
  assertSafePort,
  assertSafeRepoUrl,
  assertSafeExternalUrl,
  normalizeHost,
  isBlockedIp,
  isBlockedHostnameLiteral,
  isLoopbackHost,
  isBlockedTargetHost
};
