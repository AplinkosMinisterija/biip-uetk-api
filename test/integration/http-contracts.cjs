const path = require('path');
const root = path.resolve(__dirname, '../..');
const source = (name) => require(path.join(root, name));
const assert = require('assert').strict;
const port = Number(process.argv[2]);
assert(
  Number.isInteger(port) && port > 0 && port <= 65535,
  'Pass the local synthetic database port'
);
Object.assign(process.env, {
  DB_CONNECTION: `postgres://synthetic:synthetic@127.0.0.1:${port}/synthetic`,
  GIS_DB_CONNECTION: `postgres://synthetic:synthetic@127.0.0.1:${port}/synthetic`,
  AUTH_HOST: 'http://127.0.0.1:1',
  AUTH_API_KEY: 'synthetic-local-test',
  POSTMARK_KEY: 'synthetic-local-test',
  PORT: '0',
});
require('ts-node').register({ project: path.join(root, 'tsconfig.json') });
const { ServiceBroker } = require('moleculer');
const knex = require('knex');
const { config } = source('knexfile');
const db = knex(config);
const broker = new ServiceBroker({ logger: false });
const queued = [];
let checks = 0;
async function check(promise, predicate) {
  predicate(await promise);
  checks++;
}

(async () => {
  await db.raw('CREATE EXTENSION IF NOT EXISTS postgis');
  await db.migrate.latest({
    directory: path.join(root, 'database/migrations'),
  });
  await db.raw(`CREATE SCHEMA IF NOT EXISTS publishing;
    CREATE TABLE IF NOT EXISTS publishing.uetk_merged (
      id text PRIMARY KEY, cadastral_id text, name text, assigned_category text,
      municipality text, municipality_code integer, area double precision,
      length double precision, lat double precision, lon double precision,
      geom geometry(Geometry, 3346)
    );
    INSERT INTO publishing.uetk_merged VALUES (
      'synthetic-1', '100001', 'Synthetic river', 'RIVER', 'Synthetic municipality',
      11, 0, 200, 55, 24, ST_GeomFromText('LINESTRING(500000 6100000,501000 6101000)',3346)
    ) ON CONFLICT (id) DO NOTHING`);
  await db('users')
    .insert([
      {
        id: 101,
        authUserId: 101,
        firstName: 'Synthetic',
        lastName: 'User',
        type: 'USER',
      },
      {
        id: 102,
        authUserId: 102,
        firstName: 'Synthetic',
        lastName: 'Admin',
        type: 'ADMIN',
      },
    ])
    .onConflict('id')
    .merge();
  await db('tenants')
    .insert({ id: 201, name: 'Synthetic company', authGroupId: 301 })
    .onConflict('id')
    .merge();
  await db('tenantUsers')
    .insert({ id: 401, tenantId: 201, userId: 101, role: 'ADMIN' })
    .onConflict('id')
    .merge();
  await db('requests')
    .insert(
      [1, 2, 3].map((id) => ({
        id,
        status: id === 2 ? 'SUBMITTED' : 'APPROVED',
        createdBy: id === 3 ? 999 : 101,
        createdAt: new Date(),
        objects: JSON.stringify([{ id: '100001', type: 'CADASTRAL_ID' }]),
        data: JSON.stringify({ format: 'PDF' }),
        purpose: 'OTHER',
        purposeValue: 'Synthetic purpose',
      }))
    )
    .onConflict('id')
    .merge();
  for (const name of [
    'users',
    'tenants',
    'tenantUsers',
    'objects',
    'requests',
  ]) {
    broker.createService(source(`services/${name}.service.ts`).default);
  }
  const Auth = source('services/auth.service.ts').default;
  const registry = new ServiceBroker({ logger: false });
  const auth = registry.createService(Auth);
  broker.createService({
    name: 'auth',
    actions: {
      'users.resolveToken': (ctx) => ({
        id: ctx.meta.authToken === 'admin' ? 102 : 101,
        type: ctx.meta.authToken === 'admin' ? 'ADMIN' : 'USER',
      }),
      'apps.resolveToken': () => ({ id: 1 }),
      validateType: { ...auth.schema.actions.validateType },
    },
  });
  broker.createService({
    name: 'jobs.requests',
    actions: Object.fromEntries(
      [
        'initiatePdfGenerate',
        'initiateGdbGenerate',
        'initiateGeoJsonGenerate',
      ].map((name) => [
        name,
        (ctx) => {
          queued.push([name, ctx.params.id]);
          return { job: { id: 'synthetic-job' } };
        },
      ])
    ),
  });
  broker.createService(source('services/api.service.ts').default);
  await broker.start();
  const api = broker.getLocalService('api');
  for (const route of api.routes)
    if (route.opts.autoAliases) api.regenerateAutoAliases(route);
  const base = `http://127.0.0.1:${api.server.address().port}/uetk`;
  async function http(path, method = 'GET', token, body) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  for (const token of [undefined, 'user', 'admin']) {
    for (const path of ['/tenants/find', '/tenants/get']) {
      await check(http(path, 'POST', token), (r) =>
        assert.equal(r.status, 404)
      );
    }
  }
  await check(http('/objects'), (r) => {
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 1);
  });
  await check(http('/objects/search'), (r) => {
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 1);
  });
  await check(http('/objects?query[unknownField][$ne]=x'), (r) =>
    assert.equal(r.status, 400)
  );
  await check(
    http(
      '/objects?search=synthetic&searchFields[]=name&searchFields[]=cadastral_id&populate=geom'
    ),
    (r) => {
      assert.equal(r.status, 200);
      assert.equal(r.body.rows[0].geom.features.length, 1);
    }
  );
  const polygon = {
    type: 'Polygon',
    coordinates: [
      [
        [499000, 6099000],
        [502000, 6099000],
        [502000, 6102000],
        [499000, 6099000],
      ],
    ],
  };
  await check(
    broker.call('objects.search', { query: { geom: polygon } }),
    (r) => assert.equal(r.total, 1)
  );
  await check(
    broker.call('objects.search', { fields: 'categoryTranslate,cadastralId' }),
    (r) => assert.equal(r.rows[0].categoryTranslate, 'Upė')
  );
  await check(
    broker.call('objects.search', {
      query: { cadastralId: { $in: ['100001'] } },
      fields: 'id,cadastralId,name,municipality,municipalityCode',
    }),
    (r) => assert.equal(r.rows.length, 1)
  );
  await check(http('/requests/deleted', 'GET', 'user'), (r) =>
    assert.equal(r.status, 400)
  );
  await check(http('/requests/999/generate', 'POST', 'user'), (r) =>
    assert.equal(r.status, 404)
  );
  await check(http('/requests/3/generate', 'POST', 'user'), (r) =>
    assert.equal(r.status, 404)
  );
  await check(http('/requests/2/generate', 'POST', 'user'), (r) =>
    assert.equal(r.status, 422)
  );
  for (const suffix of ['generate', 'generate-gdb', 'generate-geojson']) {
    await check(http(`/requests/1/${suffix}`, 'POST', 'user'), (r) => {
      assert.equal(r.status, 200);
      assert.equal(r.body.generating, true);
    });
  }
  assert.equal(queued.length, 3);
  await check(http('/tenants', 'GET', 'user'), (r) => {
    assert.equal(r.status, 200);
    assert.equal(r.body.rows.length, 1);
  });
  await check(
    http('/tenants/201', 'PATCH', 'admin', {
      name: 'Synthetic updated company',
      authGroup: 999,
    }),
    (r) => assert.equal(r.status, 200)
  );
  await check(db('tenants').where({ id: 201 }).first(), (row) => {
    assert.equal(row.name, 'Synthetic updated company');
    assert.equal(row.authGroupId, 301);
  });
  await db.schema
    .withSchema('publishing')
    .renameTable('uetk_merged', 'uetk_merged_unavailable');
  try {
    await check(http('/objects'), (r) => {
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, {
        name: 'MoleculerError',
        message: 'Internal Server Error',
        code: 500,
        type: 'INTERNAL_SERVER_ERROR',
      });
    });
  } finally {
    await db.schema
      .withSchema('publishing')
      .renameTable('uetk_merged_unavailable', 'uetk_merged');
  }
  console.log(
    JSON.stringify({
      passed: checks,
      database: 'local synthetic PostGIS 14',
      queued: queued.length,
    })
  );
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await broker.stop();
    await db.destroy();
  });
