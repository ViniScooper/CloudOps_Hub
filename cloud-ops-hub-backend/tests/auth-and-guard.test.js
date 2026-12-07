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

describe('F1 — Auth Guard, Login, CIDR/DNS Normalization & User Server Isolation', () => {
  let app;
  let adminToken;
  let userToken;
  let userBToken;

  before(async () => {
    app = await createTestApp();
    adminToken = makeAdminToken();
    userToken = makeUserToken({ id: 'usr-a', email: 'usera@test.local' });
    userBToken = makeUserToken({ id: 'usr-b', email: 'userb@test.local' });
  });

  after(async () => {
    mock.restoreAll();
    if (app) await app.close();
    cleanupTestEnv();
  });

  it('GET /api/health returns 200 without auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().status, 'ok');
  });

  it('Protected routes reject unauthenticated calls with 401 AUTH_REQUIRED', async () => {
    for (const url of ['/api/servers/overview', '/api/admin/users', '/api/env']) {
      const res = await app.inject({ method: 'GET', url });
      assert.equal(res.statusCode, 401);
      assert.equal(res.json().code, 'AUTH_REQUIRED');
    }
  });

  it('POST /api/auth/login validates credentials and GET /api/auth/me returns user', async () => {
    const badRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: process.env.MASTER_EMAIL, password: 'wrong-password' }
    });
    assert.equal(badRes.statusCode, 401);

    const okRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: process.env.MASTER_EMAIL, password: process.env.MASTER_PASSWORD }
    });
    assert.equal(okRes.statusCode, 200);
    const body = okRes.json();
    assert.equal(body.success, true);
    assert.ok(body.token);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${body.token}` }
    });
    assert.equal(meRes.statusCode, 200);
    assert.equal(meRes.json().user.role, 'admin');
  });

  it('Blocks non-admin users from admin-only endpoints', async () => {
    const adminGets = ['/api/admin/users', '/api/env', '/api/servers/s23fe-metrics'];
    for (const url of adminGets) {
      const res = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${userToken}` }
      });
      assert.equal(res.statusCode, 403);
    }

    const resDrop = await app.inject({
      method: 'POST',
      url: '/api/servers/drop-caches',
      headers: { authorization: `Bearer ${userToken}` },
      payload: {}
    });
    assert.equal(resDrop.statusCode, 403);
  });

  it('Blocks non-admin S23 FE escalation via POST /api/servers/exec', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/servers/exec',
      headers: { authorization: `Bearer ${userToken}` },
      payload: {
        ip: '8.8.8.8',
        privateKey: 'dummy-key',
        serverId: 's23fe-homelab',
        port: 18022,
        user: 'u0_a719',
        command: 'id'
      }
    });
    assert.equal(res.statusCode, 403);
  });

  it('Blocks non-admin CIDR/loopback/RFC1918/IMDS/IPv6-mapped bypasses', async () => {
    const blockedHosts = [
      '127.0.0.2',
      '127.1',
      '0177.0.0.1',
      '0.0.0.0',
      '::ffff:127.0.0.1',
      '10.0.0.75',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      'localhost'
    ];
    for (const ip of blockedHosts) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/servers/connect',
        headers: { authorization: `Bearer ${userToken}` },
        payload: { ip, privateKey: 'dummy-key' }
      });
      assert.equal(res.statusCode, 403, `Expected 403 for ${ip}, got ${res.statusCode}`);
    }
  });

  it('Blocks non-admin USER_SCOPED_ROUTES without owned serverId (no admin SSH key leak)', async () => {
    const sshSpy = mock.method(deployService, 'runRemoteSsh', async () => ({ stdout: '', stderr: '', code: 0 }));
    const res = await app.inject({
      method: 'GET',
      url: '/api/docker/containers?ip=1.1.1.1',
      headers: { authorization: `Bearer ${userToken}` }
    });
    assert.equal(res.statusCode, 403);
    assert.equal(sshSpy.mock.callCount(), 0);
    sshSpy.mock.restore();
  });

  it('Enforces user server CRUD ownership & scopes overview by role (T2-F5-03)', async () => {
    // Rejects private/loopback/invalid payloads in POST /api/user/servers
    const invalidCreates = [
      { name: 'BadLoop', ip: '127.0.0.1', username: 'ubuntu', privateKey: 'KEY' },
      { name: 'BadPriv', ip: '10.0.0.75', username: 'ubuntu', privateKey: 'KEY' },
      { name: 'NoKey', ip: '203.0.113.11', port: 22, username: 'ubuntu' },
      { name: 'BlankName', ip: '203.0.113.11', port: 22, username: 'ubuntu', privateKey: 'KEY', name: '   ' },
      { name: 'BadIp', ip: 'not-an-ip', port: 22, username: 'ubuntu', privateKey: 'KEY' },
      { name: 'BadPortHigh', ip: '203.0.113.11', port: 70000, username: 'ubuntu', privateKey: 'KEY' },
      { name: 'BadPortEmpty', ip: '203.0.113.11', port: '', username: 'ubuntu', privateKey: 'KEY' },
      { name: 'BadPortNull', ip: '203.0.113.11', port: null, username: 'ubuntu', privateKey: 'KEY' }
    ];
    for (const payload of invalidCreates) {
      const badCreate = await app.inject({
        method: 'POST',
        url: '/api/user/servers',
        headers: { authorization: `Bearer ${userToken}` },
        payload
      });
      assert.ok([400, 403].includes(badCreate.statusCode), `Expected 400/403 for ${payload.name}, got ${badCreate.statusCode}`);
      assert.equal(badCreate.json().success, false);
    }

    // Create owned server for userA
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/user/servers',
      headers: { authorization: `Bearer ${userToken}` },
      payload: { name: 'My VPS', ip: '198.51.100.10', port: 2222, username: 'devops', privateKey: '-----BEGIN TEST KEY-----\nabc\n-----END TEST KEY-----' }
    });
    assert.equal(createRes.statusCode, 200);
    const createdId = createRes.json().id;
    assert.ok(createdId);

    // Overview for userA only includes userA's server and NO autonomousDb/oracle nodes
    const ovUser = await app.inject({
      method: 'GET',
      url: '/api/servers/overview',
      headers: { authorization: `Bearer ${userToken}` }
    });
    assert.equal(ovUser.statusCode, 200);
    assert.equal(ovUser.json().autonomousDb, null);
    assert.equal(ovUser.json().servers.length, 1);
    assert.equal(ovUser.json().servers[0].id, createdId);

    // UserB cannot use userA's serverId
    const crossRes = await app.inject({
      method: 'GET',
      url: `/api/docker/containers?serverId=${createdId}`,
      headers: { authorization: `Bearer ${userBToken}` }
    });
    assert.equal(crossRes.statusCode, 403);

    // UserA CAN exec on owned server via ssh2 (never calling deployService.runRemoteSsh)
    const runSshMock = mock.method(deployService, 'runRemoteSsh', async () => {
      throw new Error('runRemoteSsh must not be called for non-admin user');
    });
    const sshConnectMock = mock.method(Client.prototype, 'connect', function () {
      const self = this;
      self.exec = (cmd, cb) => {
        const stream = new EventEmitter();
        stream.stderr = new EventEmitter();
        cb(null, stream);
        process.nextTick(() => {
          stream.emit('data', Buffer.from('uid=1000(devops)\n'));
          stream.emit('close', 0);
        });
      };
      self.end = () => {};
      process.nextTick(() => self.emit('ready'));
      return self;
    });

    const execRes = await app.inject({
      method: 'POST',
      url: '/api/servers/exec',
      headers: { authorization: `Bearer ${userToken}` },
      payload: { serverId: createdId, ip: '198.51.100.10', command: 'id' }
    });
    assert.equal(execRes.statusCode, 200);
    assert.equal(execRes.json().success, true);
    assert.match(execRes.json().output, /uid=1000/);
    assert.equal(runSshMock.mock.callCount(), 0);

    sshConnectMock.mock.restore();
    runSshMock.mock.restore();

    // UserB cannot delete userA's server
    await app.inject({
      method: 'DELETE',
      url: `/api/user/servers/${createdId}`,
      headers: { authorization: `Bearer ${userBToken}` }
    });
    const listAfterB = await app.inject({
      method: 'GET',
      url: '/api/user/servers',
      headers: { authorization: `Bearer ${userToken}` }
    });
    assert.equal(listAfterB.json().servers.length, 1);

    // Admin overview includes all 3 canonical nodes
    const ovAdmin = await app.inject({
      method: 'GET',
      url: '/api/servers/overview',
      headers: { authorization: `Bearer ${adminToken}` }
    });
    assert.equal(ovAdmin.statusCode, 200);
    assert.deepEqual(
      ovAdmin.json().servers.map((s) => s.id),
      ['oracle-prod', 'oracle-micro-02', 's23fe-homelab']
    );
  });
});
