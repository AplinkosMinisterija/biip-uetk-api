import http from 'http';
import { AddressInfo } from 'net';
import { ServiceBroker } from 'moleculer';

process.env.DB_CONNECTION =
  'postgres://synthetic:synthetic@127.0.0.1:1/synthetic';
process.env.AUTH_HOST = 'http://127.0.0.1:1';
process.env.AUTH_API_KEY = 'synthetic-local-test';

function request(
  base: string,
  path: string,
  method: string,
  identity?: string,
  data?: any
) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = http.request(
      `${base}${path}`,
      {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(identity ? { Authorization: `Bearer ${identity}` } : {}),
          ...(identity?.startsWith('tenant-') ? { 'X-Profile': '31' } : {}),
        },
      },
      (res) => {
        let body = '';
        res.on('data', (part) => (body += part));
        res.on('end', () =>
          resolve({ status: res.statusCode, body: JSON.parse(body) })
        );
      }
    );
    req.on('error', reject);
    req.end(data === undefined ? undefined : JSON.stringify(data));
  });
}

describe('membership HTTP contracts with generated action metadata', () => {
  const broker = new ServiceBroker({ logger: false });
  let base: string;
  const update = jest.fn((ctx: any) => ctx.params);

  // Parallel coverage workers compile several services before building aliases.
  beforeAll(async () => {
    process.env.PORT = '0';
    const { default: UsersService } = await import(
      '../../services/users.service'
    );
    const { default: TenantsService } = await import(
      '../../services/tenants.service'
    );
    const { default: TenantUsersService } = await import(
      '../../services/tenantUsers.service'
    );
    const { default: AuthService } = await import(
      '../../services/auth.service'
    );
    const { default: ApiService } = await import('../../services/api.service');
    const registry = new ServiceBroker({ logger: false });
    // Generate the real database action schemas without starting adapters.
    const sources = [
      UsersService,
      TenantsService,
      TenantUsersService,
      AuthService,
    ].map((Service: any) => registry.createService(Service));
    for (const source of sources) {
      const actions: any = {};
      for (const [name, action] of Object.entries(
        source.schema.actions
      ) as any) {
        actions[name] = { ...action, handler: () => ({ ok: true }) };
      }
      if (source.name === 'tenants') {
        actions.update.handler = update;
        actions.updateDetails.handler = (
          source.schema.actions.updateDetails as any
        ).handler;
      }
      if (source.name === 'users') {
        actions.resolveByAuthUser.handler = (ctx: any) => ({
          id: 17,
          type: ctx.params.authUser.type,
        });
      }
      if (source.name === 'tenantUsers') {
        actions.getProfile.handler = (ctx: any) => ({
          id: 31,
          role: ctx.meta.authToken === 'tenant-admin' ? 'ADMIN' : 'USER',
        });
      }
      if (source.name === 'auth') {
        actions['users.resolveToken'].handler = (ctx: any) => ({
          id: 17,
          type: ctx.meta.authToken === 'admin' ? 'ADMIN' : 'USER',
        });
        actions.validateType.handler = (
          source.schema.actions.validateType as any
        ).handler;
      }
      broker.createService({ name: source.name, actions });
    }
    // A real client uses the public action-name URL as well as /objects.
    broker.createService({
      name: 'objects',
      actions: {
        search: {
          rest: 'GET /',
          auth: 'PUBLIC',
          handler: () => ({ rows: [] as any[] }),
        },
      },
    } as any);
    broker.createService(ApiService as any);
    await broker.start();
    const api: any = broker.getLocalService('api');
    base = `http://127.0.0.1:${
      (api.server.address() as AddressInfo).port
    }/uetk`;
    for (let attempt = 0; attempt < 50; attempt++) {
      if ((await request(base, '/tenants', 'GET', 'admin')).status === 200)
        break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, 30000);

  afterAll(() => broker.stop());

  it.each([undefined, 'user', 'tenant-user', 'tenant-admin', 'admin'])(
    'refuses direct membership action POSTs for %s before invoking their handlers',
    async (identity) => {
      for (const path of [
        '/tenants/find',
        '/tenants/get',
        '/tenants/findOrCreate',
        '/users/find',
        '/users/updateUser',
        '/tenantUsers/find',
      ]) {
        expect(
          (await request(base, path, 'POST', identity, { id: 17 })).status
        ).toBe(404);
      }
    }
  );

  it.each(['user', 'tenant-user', 'tenant-admin', 'admin'])(
    'keeps tenant reads and the current-user/profile aliases for %s',
    async (identity) => {
      for (const path of [
        '/tenants',
        '/tenants/31',
        '/users/me',
        '/profiles',
      ]) {
        expect((await request(base, path, 'GET', identity)).status).toBe(200);
      }
    }
  );

  it('requires authentication and retains user-list role restrictions', async () => {
    expect((await request(base, '/tenants', 'GET')).status).toBe(401);
    expect((await request(base, '/users', 'GET', 'user')).status).toBe(401);
    for (const identity of ['tenant-user', 'tenant-admin', 'admin']) {
      expect((await request(base, '/users', 'GET', identity)).status).toBe(200);
    }
  });

  it.each(['tenant-admin', 'admin'])(
    'keeps tenant PATCH for %s while dropping server-owned fields',
    async (identity) => {
      update.mockClear();
      const result = await request(base, '/tenants/31', 'PATCH', identity, {
        name: 'Synthetic company',
        authGroup: 100,
        authGroupId: 101,
      });
      expect(result.status).toBe(200);
      expect(result.body).toEqual({ id: '31', name: 'Synthetic company' });
      expect(update).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['user', 'tenant-user'])(
    'refuses tenant PATCH for %s',
    async (identity) => {
      expect(
        (await request(base, '/tenants/31', 'PATCH', identity, {})).status
      ).toBe(401);
    }
  );

  it('keeps both public object-search URLs', async () => {
    expect((await request(base, '/objects', 'GET')).status).toBe(200);
    expect((await request(base, '/objects/search', 'GET')).status).toBe(200);
  });
});
