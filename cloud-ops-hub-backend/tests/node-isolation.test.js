const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { Client } = require('ssh2');
const {
  makeAdminToken,
  makeUserToken,
  createTestApp,
  cleanupTestEnv
} = require('./helpers/testEnv');
const deployService = require('../src/deployService');

describe('F2 — Cross-Node Isolation (127.0.0.1 Collision), Contracts & No Fake Healthy Fallbacks', () => {
  let app;
  let adminToken;
  let userToken;

  before(async () => {
    app = await createTestApp();
    adminToken = makeAdminToken();
    userToken = makeUserToken();
  });

  after(async () => {
    mock.restoreAll();
    if (app) await app.close();
    cleanupTestEnv();
  });

  it('deployService.runRemoteSsh rejects loopback targets immediately', async () => {
    await assert.rejects(
      () => deployService.runRemoteSsh('echo hi', '127.0.0.1'),
      /Isolation Guard/
    );
    await assert.rejects(
      () => deployService.runRemoteSsh('echo hi', 'localhost'),
      /Isolation Guard/
    );
  });

  it('Rejects s23fe-homelab and bare 127.0.0.1 across all Oracle-only routes', async () => {
    const sshSpy = mock.method(deployService, 'runRemoteSsh', async () => {
      throw new Error('Should never invoke runRemoteSsh for rejected S23/127.0.0.1');
    });

    const checks = [
      { method: 'POST', url: '/api/servers/drop-caches', payload: { serverId: 's23fe-homelab' } },
      { method: 'POST', url: '/api/servers/drop-caches', payload: { ip: '127.0.0.1' } },
      { method: 'POST', url: '/api/docker/action', payload: { serverId: 's23fe-homelab', container: 'boteco_backend', action: 'restart' } },
      { method: 'POST', url: '/api/docker/optimize-logs', payload: { serverId: 's23fe-homelab' } },
      { method: 'GET', url: '/api/docker/containers?serverId=s23fe-homelab' },
      { method: 'GET', url: '/api/docker/containers?ip=127.0.0.1' },
      { method: 'GET', url: '/api/docker/logs/boteco_backend?serverId=s23fe-homelab' },
      { method: 'GET', url: '/api/nginx/hosts?serverId=s23fe-homelab' },
      { method: 'GET', url: '/api/system/logs?serverId=s23fe-homelab' },
      { method: 'GET', url: '/api/security/threats?serverId=s23fe-homelab' },
      { method: 'POST', url: '/api/security/ban-ip', payload: { serverId: 's23fe-homelab', banIp: '8.8.8.8' } },
      { method: 'POST', url: '/api/docker/prune', payload: { serverId: 's23fe-homelab' } },
      { method: 'GET', url: '/api/network/pings?serverId=s23fe-homelab' }
    ];

    for (const c of checks) {
      const res = await app.inject({
        method: c.method,
        url: c.url,
        headers: { authorization: `Bearer ${adminToken}` },
        ...(c.payload ? { payload: c.payload } : {})
      });
      assert.equal(res.statusCode, 400, `Expected 400 for ${c.method} ${c.url}, got ${res.statusCode}`);
      assert.equal(res.json().success, false);
    }

    assert.equal(sshSpy.mock.callCount(), 0);
    sshSpy.mock.restore();
  });

  it('GET /api/system/logs respects target ip parameter', async () => {
    const calls = [];
    const sshMock = mock.method(deployService, 'runRemoteSsh', async (cmd, ip) => {
      calls.push({ cmd, ip });
      return { stdout: '2026-12-05T12:00:00+0000 host kernel: ok', stderr: '', code: 0 };
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/system/logs?ip=137.131.187.54',
      headers: { authorization: `Bearer ${adminToken}` }
    });
    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].ip, '137.131.187.54');

    sshMock.mock.restore();
  });

  it('POST /api/servers/exec returns success:false on non-zero exit code', async () => {
    const sshConnectMock = mock.method(Client.prototype, 'connect', function () {
      const self = this;
      self.exec = (cmd, cb) => {
        const stream = new EventEmitter();
        stream.stderr = new EventEmitter();
        cb(null, stream);
        process.nextTick(() => {
          stream.stderr.emit('data', Buffer.from('command not found\n'));
          stream.emit('close', 127);
        });
      };
      self.end = () => {};
      process.nextTick(() => self.emit('ready'));
      return self;
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/servers/exec',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        ip: '198.51.100.20',
        user: 'ubuntu',
        privateKey: '-----BEGIN TEST KEY-----\nabc\n-----END TEST KEY-----',
        command: 'nonexistent_cmd'
      }
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().success, false);
    assert.equal(res.json().exitCode, 127);

    sshConnectMock.mock.restore();
  });

  it('POST /api/servers/connect and GET /api/system/metrics return 502 (never 401 or fake Healthy) on SSH error', async () => {
    const sshConnectMock = mock.method(Client.prototype, 'connect', function () {
      const self = this;
      self.end = () => {};
      process.nextTick(() => self.emit('error', new Error('ECONNREFUSED')));
      return self;
    });

    const connRes = await app.inject({
      method: 'POST',
      url: '/api/servers/connect',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { ip: '192.0.2.1', user: 'ubuntu', privateKey: '-----BEGIN TEST KEY-----\nabc\n-----END TEST KEY-----' }
    });
    assert.equal(connRes.statusCode, 502);
    assert.equal(connRes.json().success, false);

    sshConnectMock.mock.restore();

    const sshFailMock = mock.method(deployService, 'runRemoteSsh', async () => {
      throw new Error('SSH unreachable');
    });
    const metricsRes = await app.inject({
      method: 'GET',
      url: '/api/system/metrics?ip=137.131.185.243',
      headers: { authorization: `Bearer ${adminToken}` }
    });
    assert.equal(metricsRes.statusCode, 502);
    assert.equal(metricsRes.json().success, false);
    assert.equal(metricsRes.json().metrics, undefined);

    sshFailMock.mock.restore();
  });

  it('T2-F2-04: POST /api/servers/connect & /exec reject invalid ports/hosts with 400 and map ETIMEDOUT to 504', async () => {
    const sshSpy = mock.method(Client.prototype, 'connect', function () {
      throw new Error('Should never connect SSH for invalid port/host');
    });

    for (const badPort of [0, -1, 65536, 'abc', true, null, '']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/servers/connect',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { ip: '203.0.113.63', port: badPort, user: 'ubuntu', privateKey: '-----BEGIN TEST KEY-----\nabc\n-----END TEST KEY-----' }
      });
      assert.equal(res.statusCode, 400, `Expected 400 for connect port ${String(badPort)}, got ${res.statusCode}`);
      assert.equal(res.json().success, false);

      const execBadPort = await app.inject({
        method: 'POST',
        url: '/api/servers/exec',
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { ip: '203.0.113.63', port: badPort, user: 'ubuntu', privateKey: 'KEY', command: 'id' }
      });
      assert.equal(execBadPort.statusCode, 400, `Expected 400 for exec port ${String(badPort)}, got ${execBadPort.statusCode}`);
      assert.equal(execBadPort.json().success, false);
    }

    const badHostConn = await app.inject({
      method: 'POST',
      url: '/api/servers/connect',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { ip: 'not-an-ip', port: 22, user: 'ubuntu', privateKey: 'KEY' }
    });
    assert.equal(badHostConn.statusCode, 400);
    assert.equal(badHostConn.json().success, false);
    assert.equal(sshSpy.mock.callCount(), 0);
    sshSpy.mock.restore();

    const timeoutMock = mock.method(Client.prototype, 'connect', function () {
      const self = this;
      self.end = () => {};
      const err = new Error('Connection timed out');
      err.code = 'ETIMEDOUT';
      process.nextTick(() => self.emit('error', err));
      return self;
    });

    const timeoutRes = await app.inject({
      method: 'POST',
      url: '/api/servers/connect',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { ip: '203.0.113.64', port: 22, user: 'ubuntu', privateKey: '-----BEGIN TEST KEY-----\nabc\n-----END TEST KEY-----' }
    });
    assert.equal(timeoutRes.statusCode, 504);
    assert.equal(timeoutRes.json().success, false);
    timeoutMock.mock.restore();
  });

  it('T2-F3-03: Rejects s23fe-homelab & 127.0.0.1:18022 on Cloudflare, bot, and migration routes without SSH calls', async () => {
    const sshCalls = [];
    const sshSpy = mock.method(deployService, 'runRemoteSsh', async (cmd, ip) => {
      sshCalls.push({ cmd, ip });
      return { stdout: '{}', stderr: '', code: 0 };
    });

    const rejected = [
      { method: 'POST', url: '/api/cloudflare/regenerate', payload: { serverId: 's23fe-homelab' } },
      { method: 'POST', url: '/api/cloudflare/regenerate', payload: { ip: '127.0.0.1', port: 18022 } },
      { method: 'GET', url: '/api/cloudflare/status?serverId=s23fe-homelab' },
      { method: 'POST', url: '/api/cloudflare/map-domain', payload: { serverId: 's23fe-homelab', domain: 'app.example.com', port: 3000 } },
      { method: 'POST', url: '/api/cloudflare/delete-domain', payload: { serverId: 's23fe-homelab', domain: 'app.example.com' } },
      { method: 'GET', url: '/api/oracle/scraper/cloud-status?serverId=s23fe-homelab' },
      { method: 'GET', url: '/api/bots/job-bot/status?serverId=s23fe-homelab' },
      { method: 'POST', url: '/api/bots/job-bot/toggle', payload: { serverId: 's23fe-homelab', paused: true } },
      { method: 'GET', url: '/api/migration/projects?serverId=s23fe-homelab' }
    ];

    for (const req of rejected) {
      const res = await app.inject({
        method: req.method,
        url: req.url,
        headers: { authorization: `Bearer ${adminToken}` },
        ...(req.payload ? { payload: req.payload } : {})
      });
      assert.equal(res.statusCode, 400, `Expected 400 for ${req.method} ${req.url}, got ${res.statusCode}`);
      assert.equal(res.json().success, false);
    }
    assert.equal(sshCalls.length, 0);

    // map-domain on oracle-prod with app port 18080 must NOT misclassify as s23fe-homelab
    const map18080 = await app.inject({
      method: 'POST',
      url: '/api/cloudflare/map-domain',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { serverId: 'oracle-prod', domain: 'edge18080.example.com', port: 18080, type: 'Túnel Cloudflare' }
    });
    assert.equal(map18080.statusCode, 200);
    assert.equal(map18080.json().success, true);

    // job-bot/toggle with paused: false runs rm -f /home/ubuntu/auto_apply_bot/.paused without being blocked
    const resumeBot = await app.inject({
      method: 'POST',
      url: '/api/bots/job-bot/toggle',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { paused: false }
    });
    assert.equal(resumeBot.statusCode, 200);
    assert.equal(resumeBot.json().success, true);

    sshSpy.mock.restore();
  });

  it('WebSocket /ws/terminal rejects missing token (401) and non-admin token (403)', async () => {
    const noToken = await app.inject({ method: 'GET', url: '/ws/terminal' });
    assert.equal(noToken.statusCode, 401);

    const userDenied = await app.inject({
      method: 'GET',
      url: `/ws/terminal?token=${encodeURIComponent(userToken)}`
    });
    assert.equal(userDenied.statusCode, 403);
  });
});
