const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const {
  makeAdminToken,
  createTestApp,
  cleanupTestEnv
} = require('./helpers/testEnv');
const secretProvider = require('../src/secretProvider');
const deployService = require('../src/deployService');
const cloudflareService = require('../src/cloudflareService');
const cronService = require('../src/cronService');
const backupService = require('../src/backupService');
const auditService = require('../src/auditService');
const { sanitizeBashCommand } = require('../src/security');

describe('F4 — Security Hardening (Path Traversal, Injection, SSRF & Audit Attribution)', () => {
  let app;
  let adminToken;

  before(async () => {
    app = await createTestApp();
    adminToken = makeAdminToken({ email: 'auditor@test.local' });
  });

  after(async () => {
    mock.restoreAll();
    if (app) await app.close();
    cleanupTestEnv();
  });

  it('Blocks path traversal and prototype pollution in /api/env and secretProvider', async () => {
    await assert.rejects(() => secretProvider.getSecrets('../../package'), /inválido/i);
    await assert.rejects(() => secretProvider.saveSecrets('__proto__', { A: '1' }), /inválido/i);

    const getTrav = await app.inject({
      method: 'GET',
      url: '/api/env?project=../../package',
      headers: { authorization: `Bearer ${adminToken}` }
    });
    assert.equal(getTrav.statusCode, 400);

    const postTrav = await app.inject({
      method: 'POST',
      url: '/api/env',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { project: '../users', envVars: [{ key: 'FOO', value: 'bar' }] }
    });
    assert.equal(postTrav.statusCode, 400);

    const badVarKey = await app.inject({
      method: 'POST',
      url: '/api/env',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { project: 'cloudops_hub', envVars: [{ key: 'BAD;KEY', value: '1' }] }
    });
    assert.equal(badVarKey.statusCode, 400);
  });

  it('Blocks command injection across deployService, cloudflareService, and sanitizeBashCommand', async () => {
    const sshSpy = mock.method(deployService, 'runRemoteSsh', async () => ({ stdout: '', stderr: '', code: 0 }));

    assert.equal(
      deployService.resolveProjectDir('furdunco'),
      '/home/ubuntu/furdunco_cafe_cultura'
    );

    await assert.rejects(
      () => deployService.executeDeploy({ project: 'a; rm -rf /', branch: 'main' }),
      /inválido/i
    );
    await assert.rejects(
      () => deployService.executeDeploy({ project: 'furdunco', branch: 'main;id' }),
      /inválido/i
    );
    await assert.rejects(
      () => deployService.cloneAndLaunchProject({ repoUrl: 'file:///etc/passwd' }),
      /HTTPS/i
    );
    await assert.rejects(
      () => deployService.setupGitOnVm({ name: 'test\nrm -rf /', email: 'a@b.com' }),
      /inválido/i
    );
    await assert.rejects(
      () => cloudflareService.mapOrReplaceDomain({ domain: "a.com';id#'", port: 3000 }),
      /Domínio inválido/i
    );

    assert.equal(sshSpy.mock.callCount(), 0);
    sshSpy.mock.restore();

    assert.equal(sanitizeBashCommand("r'm' -rf /").safe, false);
    assert.equal(sanitizeBashCommand('cat /home/ubuntu/.env').safe, false);
    assert.equal(sanitizeBashCommand('cat ~/.ssh/id_ed25519_s23fe').safe, false);
    assert.equal(sanitizeBashCommand('$(whoami)', { mode: 'interactive' }).safe, false);
    assert.equal(sanitizeBashCommand('cat ~/.ssh/id_ed25519.pub 2>/dev/null', { mode: 'internal' }).safe, true);
  });

  it('Blocks SSRF URLs in cronService and restricts backup shortcut strictly by job.id', async () => {
    const ssrfUrls = [
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:3005/api/backups/create',
      'http://10.0.0.75/secret',
      'http://[::ffff:127.0.0.1]/',
      'file:///etc/passwd'
    ];

    for (const targetUrl of ssrfUrls) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/cron/jobs',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { name: 'SSRF', targetUrl }
      });
      assert.equal(res.statusCode, 400, `Expected 400 for SSRF URL ${targetUrl}`);
    }

    const backupSpy = mock.method(backupService, 'createBackup', async () => ({ success: true }));
    const fetchMock = mock.method(global, 'fetch', async () => ({ status: 200 }));
    await cronService.executeJob({
      id: 'cron_custom_1',
      targetUrl: 'https://1.1.1.1/api/backups/create',
      method: 'GET'
    });
    assert.equal(backupSpy.mock.callCount(), 0);
    fetchMock.mock.restore();
    backupSpy.mock.restore();
  });

  it('Records authenticated request.user.email in auditService across critical endpoints', async () => {
    auditService.clearEvents();
    const sshMock = mock.method(deployService, 'runRemoteSsh', async () => ({ stdout: 'ok', stderr: '', code: 0 }));

    await app.inject({
      method: 'POST',
      url: '/api/docker/action',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { container: 'boteco_backend', action: 'restart', user: 'spoofed_attacker' }
    });

    await app.inject({
      method: 'POST',
      url: '/api/env',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { project: 'cloudops_hub', envVars: [{ key: 'TEST_VAR', value: '123' }] }
    });

    await app.inject({
      method: 'POST',
      url: '/api/security/ban-ip',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { banIp: '203.0.113.50' }
    });

    const events = auditService.getRecentEvents(20);
    assert.ok(events.length >= 3);
    for (const ev of events) {
      assert.equal(ev.user, 'auditor@test.local');
    }

    sshMock.mock.restore();
  });

  it('T2-F4-01: HTTP deploy, clone-and-launch, and git/setup-vm reject command injection with 400 and 0 SSH calls', async () => {
    const sshSpy = mock.method(deployService, 'runRemoteSsh', async () => {
      throw new Error('SSH must not be called on rejected injection inputs');
    });

    const cases = [
      { url: '/api/deploy', payload: { project: 'boteco; id', branch: 'main' } },
      { url: '/api/deploy', payload: { project: 'cardapio_digital', branch: 'main && cat /etc/passwd' } },
      { url: '/api/projects/clone-and-launch', payload: { repoUrl: 'https://github.com/org/repo.git; touch /tmp/pwn', projectName: 'evil' } },
      { url: '/api/git/setup-vm', payload: { name: 'a"; id #', email: 'dev@example.com' } },
      { url: '/api/git/setup-vm', payload: { name: 'Valid User', email: 'bad$(id)@example.com' } },
      { url: '/api/git/setup-vm', payload: { name: { bad: 1 }, email: 'dev@example.com' } }
    ];

    for (const c of cases) {
      const res = await app.inject({
        method: 'POST',
        url: c.url,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: c.payload
      });
      assert.equal(res.statusCode, 400, `Expected 400 for ${c.url} ${JSON.stringify(c.payload)}, got ${res.statusCode}`);
      assert.equal(res.json().success, false);
    }

    assert.equal(sshSpy.mock.callCount(), 0);
    sshSpy.mock.restore();
  });

  it('T2-F4-04: POST /api/servers/exec rejects empty/blank commands (400) and destructive/injection variants (403)', async () => {
    const sshSpy = mock.method(deployService, 'runRemoteSsh', async () => {
      throw new Error('SSH must not run for empty or blocked exec commands');
    });

    for (const emptyCmd of ['', '   ', '\t']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/servers/exec',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { serverId: 'oracle-prod', command: emptyCmd }
      });
      assert.equal(res.statusCode, 400, `Expected 400 for empty command ${JSON.stringify(emptyCmd)}`);
      assert.equal(res.json().success, false);
    }

    const blockedCommands = [
      'rm -rf /',
      'rm -rf /*',
      'ls; rm -rf /',
      'echo $(id)',
      'echo `whoami`',
      'ls\nrm -rf /',
      'rm -r -f /',
      'rm -rf ~'
    ];
    for (const cmd of blockedCommands) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/servers/exec',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { serverId: 'oracle-prod', command: cmd }
      });
      assert.equal(res.statusCode, 403, `Expected 403 for ${JSON.stringify(cmd)}, got ${res.statusCode}`);
      assert.equal(res.json().success, false);
    }

    assert.equal(sshSpy.mock.callCount(), 0);
    sshSpy.mock.restore();
  });

  it('T2-F4-05: /api/security/ban-ip and /api/migration/test-target reject invalid/SSRF targets with 400 and 0 SSH calls', async () => {
    const sshSpy = mock.method(deployService, 'runRemoteSsh', async () => {
      throw new Error('SSH must not run on invalid ban-ip');
    });

    for (const badIp of ['999.999.999.999', '127.0.0.1', '1.2.3.4; id', ['8.8.8.8']]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/security/ban-ip',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { ip: '137.131.185.243', banIp: badIp }
      });
      assert.equal(res.statusCode, 400, `Expected 400 for banIp ${JSON.stringify(badIp)}, got ${res.statusCode}`);
      assert.equal(res.json().success, false);
    }

    for (const badTarget of [
      { host: '169.254.169.254', port: 22, user: 'ubuntu', privateKey: 'KEY' },
      { host: '127.0.0.1', port: 22, user: 'ubuntu', privateKey: 'KEY' },
      { host: '203.0.113.50', port: 0, user: 'ubuntu', privateKey: 'KEY' },
      { host: 'not-an-ip', port: 22, user: 'ubuntu', privateKey: 'KEY' }
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/migration/test-target',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: badTarget
      });
      assert.equal(res.statusCode, 400, `Expected 400 for test-target ${JSON.stringify(badTarget)}, got ${res.statusCode}`);
      assert.equal(res.json().success, false);
      assert.equal(res.json().ok, false);
    }

    const tfBad = await app.inject({
      method: 'POST',
      url: '/api/migration/generate-terraform',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { host: 'localhost', provider: 'hostinger', project: 'webapp' }
    });
    assert.equal(tfBad.statusCode, 400);

    assert.equal(sshSpy.mock.callCount(), 0);
    sshSpy.mock.restore();
  });
});
