import http from 'http';
import { ServiceBroker } from 'moleculer';

type Sql = { sql: string; bindings: unknown[] };

function stubSql(adapter: any, rows: (query: Sql) => object[]) {
  // Keep the real Knex compiler, driver response handling, and service mixins.
  const client = adapter.client.client;
  jest.spyOn(client, 'acquireConnection').mockResolvedValue({});
  jest.spyOn(client, 'releaseConnection').mockResolvedValue(undefined);
  return jest
    .spyOn(client, '_query')
    .mockImplementation(async (_, query: Sql) => ({
      ...query,
      response: { command: 'SELECT', rows: rows(query) },
    }));
}

const gisRow: Record<string, unknown> = {
  id: 'synthetic-1',
  cadastral_id: '100001',
  name: 'Synthetic river',
  assigned_category: 'RIVER',
  municipality: 'Synthetic municipality',
  municipality_code: 11,
  area: 0,
  length: 200,
  lat: 55,
  lon: 24,
  geom: null,
};

const polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [500000, 6100000],
      [501000, 6100000],
      [501000, 6101000],
      [500000, 6100000],
    ],
  ],
};

const caller = { meta: { user: { id: 101, type: 'USER' } } };

const formats = [
  ['generatePdf', 'initiatePdfGenerate', 'PDF'],
  ['generateGdb', 'initiateGdbGenerate', 'GDB'],
  ['generateGeoJson', 'initiateGeoJsonGenerate', 'GEOJSON'],
];

describe('objects and requests public action validation', () => {
  const broker = new ServiceBroker({ logger: false });
  const queued = jest.fn((_action: string, _params: unknown) => ({
    job: { id: 'synthetic-job' },
  }));
  let objectsSql: jest.SpyInstance;
  let requestsSql: jest.SpyInstance;
  let api: any;
  let requests: any;
  const databaseError = new Error('Synthetic database failure');

  beforeAll(async () => {
    process.env.DB_CONNECTION ||=
      'postgres://synthetic:synthetic@127.0.0.1:1/synthetic';
    process.env.GIS_DB_CONNECTION ||= process.env.DB_CONNECTION;
    process.env.AUTH_HOST ||= 'http://127.0.0.1:1';
    process.env.AUTH_API_KEY ||= 'synthetic-local-test';
    process.env.POSTMARK_KEY ||= 'synthetic-local-test';
    process.env.PORT = '0';

    const { default: ApiService } = await import('../../services/api.service');
    const { default: ObjectsService } = await import(
      '../../services/objects.service'
    );
    const { default: RequestsService } = await import(
      '../../services/requests.service'
    );
    const objects: any = broker.createService(ObjectsService as any);
    requests = broker.createService(RequestsService as any);
    api = broker.createService(ApiService as any);
    broker.createService({
      name: 'jobs.requests',
      actions: Object.fromEntries(
        formats.map(([, action]) => [
          action,
          (ctx: any) => queued(action, ctx.params),
        ])
      ),
    });

    await broker.start();
    for (const route of api.routes) {
      if (route.opts.autoAliases) api.regenerateAutoAliases(route);
    }

    objectsSql = stubSql(await objects.getAdapter(), ({ sql }) => {
      if (!sql.includes('"publishing"."uetk_merged"')) {
        throw new Error('Unknown GIS table');
      }
      const identifiers = new Set([
        'publishing',
        'uetk_merged',
        'q_deep',
        'count',
        ...Object.keys(gisRow),
      ]);
      const outsideLiterals = sql.replace(/'(?:[^']|'')*'/g, '');
      for (const [, identifier] of outsideLiterals.matchAll(/"([^"]+)"/g)) {
        if (!identifiers.has(identifier)) throw new Error('Unknown GIS column');
      }
      return sql.includes('count(*)') ? [{ count: '1' }] : [gisRow];
    });
    requestsSql = stubSql(await requests.getAdapter(), ({ sql, bindings }) => {
      if (sql.includes('ST_AsGeoJSON')) {
        return [{ id: 10, geom: polygon }];
      }

      const id = Number(bindings[bindings.length - 1]);
      if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
        throw new Error('Invalid parameter for synthetic integer column');
      }
      if (id === 99) throw databaseError;
      if (sql.includes('"created_by" =') && !bindings.includes(101)) return [];
      if (sql.includes('"tenant_id" =') && !bindings.includes(201)) return [];
      if (id === 50) return [];

      return [
        {
          id,
          created_by: 101,
          deleted_at: null,
          tenant_id: null,
          status: id === 8 ? 'SUBMITTED' : 'APPROVED',
          objects:
            id === 11
              ? [{ id: '100001', type: 'CADASTRAL_ID' }, null]
              : [9, 10].includes(id)
              ? []
              : [{ id: '100001', type: 'CADASTRAL_ID' }],
          geom: id === 10 ? 'synthetic-geometry' : null,
        },
      ];
    });
  });

  afterAll(() => broker.stop());
  beforeEach(() => {
    objectsSql.mockClear();
    requestsSql.mockClear();
    queued.mockClear();
  });

  it.each([{}, { query: {} }, { query: '{}' }, { query: '' }])(
    'lists the GIS table with an empty query %j',
    async (params) => {
      await expect(
        broker.call('objects.search', params)
      ).resolves.toMatchObject({
        rows: [
          {
            id: 'synthetic-1',
            category: 'RIVER',
            lng: 24,
            cadastralId: '100001',
          },
        ],
        total: 1,
        page: 1,
      });
      expect(objectsSql.mock.calls.map(([, query]) => query.sql)).toEqual([
        expect.stringContaining('order by "name" asc'),
        expect.stringContaining('count(*)'),
      ]);
    }
  );

  it('serves the default GET /objects with API auto-aliases', async () => {
    const port: number = api.server.address().port;
    const response = await new Promise<{ status: number; body: string }>(
      (resolve, reject) => {
        http
          .get(`http://127.0.0.1:${port}/uetk/objects`, (res) => {
            res.setEncoding('utf8');
            let body = '';
            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('end', () => resolve({ status: res.statusCode, body }));
            res.on('error', reject);
          })
          .on('error', reject);
      }
    );
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      rows: [{ id: 'synthetic-1' }],
      total: 1,
    });
  });

  it.each(
    [
      ['name', 'cadastral_id'],
      ['name', 'cadastralId'],
    ].map((searchFields) => [searchFields])
  )('searches using %j', async (searchFields) => {
    await expect(
      broker.call('objects.search', {
        search: 'synthetic',
        searchFields,
        query: JSON.stringify({ category: { $in: ['RIVER'] } }),
        page: '2',
        pageSize: '5',
      })
    ).resolves.toMatchObject({ page: 2, pageSize: 5 });
    const sql = objectsSql.mock.calls[0][1] as Sql;
    expect(sql.sql).toContain('"assigned_category" in');
    expect(sql.sql).toContain('"name" ILIKE');
    expect(sql.sql).toContain('"cadastral_id" ILIKE');
    expect(sql.bindings).toEqual(['RIVER', '%synthetic%', '%synthetic%', 5, 5]);
  });

  it('keeps supported comparison, element and logical operators', async () => {
    await broker.call('objects.search', {
      fields: 'name,cadastralId',
      populate: [],
      query: {
        $and: [
          {
            $or: [
              { category: { $eq: 'RIVER' } },
              { category: { $ne: 'POND' } },
            ],
          },
          {
            $nor: [
              { name: { $nin: ['A', 'B'] } },
              { cadastralId: { $exists: false } },
            ],
          },
          { $not: { name: 'Synthetic pond' } },
          { length: { $gt: 1, $gte: 2, $lt: 400, $lte: 300, $not: 3 } },
        ],
      },
    });
    const { sql } = objectsSql.mock.calls[0][1] as Sql;
    expect(sql).toContain('"assigned_category" =');
    expect(sql).toContain('"assigned_category" !=');
    expect(sql).toContain('"cadastral_id" is null');
    expect(sql).toContain('"name" not in');
    expect(sql).toMatch(
      /"length" > .*"length" >= .*"length" < .*"length" <= .*not "length" =/
    );
  });

  it('keeps object and JSON filters and their text matching', async () => {
    await broker.call('objects.search', {
      filter: JSON.stringify({ $or: { name: 'river' }, municipalityCode: 11 }),
    });
    const { sql, bindings } = objectsSql.mock.calls[0][1] as Sql;
    expect(sql).toContain('name ilike');
    expect(sql).toContain('"municipality_code" =');
    expect(bindings).toContain('%river%');
    expect(bindings).toContain(11);
  });

  it('accepts raw conditions constructed by trusted list callers', async () => {
    await broker.call('objects.list', {
      query: {
        $raw: { condition: '?? = ?', bindings: ['name', 'Synthetic river'] },
      },
    });
    expect(objectsSql.mock.calls[0][1].sql).toContain('"name" = $1');
  });

  it('keeps a top-level geometry filter', async () => {
    await broker.call('objects.search', {
      query: { geom: JSON.stringify(polygon) },
    });
    expect(objectsSql.mock.calls[0][1].sql).toContain('ST_intersects');
  });

  it.each([
    { query: '{' },
    { query: 'null' },
    { query: '[]' },
    { query: { unknownField: 1 } },
    { query: { categoryTranslate: 'Synthetic' } },
    { query: { name: { $unknown: 'Synthetic' } } },
    {
      query: {
        $raw: { condition: '?? = ?', bindings: ['name', 'Synthetic river'] },
      },
    },
    { query: { $eq: 'Synthetic' } },
    { query: { $or: { name: 'Synthetic' } } },
    { query: { $and: [{ name: 'Synthetic' }, false] } },
    { query: { $nor: [] } },
    { query: { $not: 'Synthetic' } },
    { query: { name: { $in: 'Synthetic' } } },
    { query: { name: { $exists: 1 } } },
    { query: { name: { $gt: {} } } },
    { query: { municipalityCode: 'not a number' } },
    { query: { geom: { type: 'FeatureCollection', features: [null] } } },
    { filter: '{' },
    { filter: { $or: ['Synthetic'] } },
    { filter: { unknownField: 'Synthetic' } },
    { filter: { name: { $unknown: 1 } } },
    { search: 'river', searchFields: [] },
    { search: 'river', searchFields: ['unknownField'] },
    { search: 'river', searchFields: ['geom'] },
    { search: 'river', searchFields: ['name.other'] },
    { searchFields: ['unknownField'] },
    { page: '1.5' },
    { pageSize: '0' },
    { page: '9007199254740992' },
    { page: '9007199254740991', pageSize: 2 },
    { limit: 'invalid' },
    { offset: '-1' },
    { sort: { name: 'asc' } },
    { populate: 'unknownField' },
    { fields: 'unknownField' },
  ])('rejects malformed object list input before SQL %j', async (params) => {
    const result: any = await broker
      .call('objects.search', params)
      .catch((error) => error);
    expect([400, 422]).toContain(result.code);
    expect(objectsSql).not.toHaveBeenCalled();
  });

  it('maps GET /requests/deleted to the existing get-by-ID alias', () => {
    expect(api.resolveAlias('/uetk/requests/deleted', 'GET')).toMatchObject({
      alias: { action: 'requests.get' },
      params: { id: 'deleted' },
    });
  });

  it.each(['deleted', '1.5', '0', '-1', '2147483648'])(
    'rejects request ID %s before SQL',
    async (id) => {
      await expect(
        broker.call('requests.get', { id }, caller)
      ).rejects.toMatchObject({ code: 400 });
      expect(requestsSql).not.toHaveBeenCalled();
    }
  );

  it('gets a visible request by decimal ID', async () => {
    await expect(
      broker.call('requests.get', { id: '0007' }, caller)
    ).resolves.toMatchObject({
      id: 7,
      status: 'APPROVED',
    });
    expect(requestsSql.mock.calls[0][1].sql).toContain('"created_by" =');
  });

  it('preserves get-by-ID not-found and unrelated database errors', async () => {
    await expect(
      broker.call('requests.get', { id: '50' }, caller)
    ).rejects.toMatchObject({ code: 404 });
    await expect(
      broker.call('requests.get', { id: '99' }, caller)
    ).rejects.toThrow('Synthetic database failure');
  });

  describe.each(formats)('%s', (action, queueAction, format) => {
    const call = (id: unknown, options = caller as any) =>
      broker.call(`requests.${action}`, { id, scope: false }, options);

    it.each(['deleted', 0, -1, 1.5, '2147483648'])(
      'rejects ID %s before resolving or enqueueing',
      async (id) => {
        const result: any = await call(id).catch((error) => error);
        expect([400, 422]).toContain(result.code);
        expect(requestsSql).not.toHaveBeenCalled();
        expect(queued).not.toHaveBeenCalled();
      }
    );

    it('returns 404 for missing and inaccessible requests', async () => {
      await expect(call(50)).rejects.toMatchObject({ code: 404 });
      await expect(
        call(7, { meta: { user: { id: 102, type: 'USER' } } })
      ).rejects.toMatchObject({ code: 404 });
      await expect(
        call(7, { meta: { user: caller.meta.user, profile: { id: 202 } } })
      ).rejects.toMatchObject({ code: 404 });
      expect(queued).not.toHaveBeenCalled();
    });

    it('rejects unapproved and empty requests before enqueueing', async () => {
      await expect(call(8)).rejects.toMatchObject({ code: 422 });
      await expect(call(9)).rejects.toMatchObject({ code: 422 });
      expect(queued).not.toHaveBeenCalled();
    });

    it('rejects invalid stored selections before enqueueing', async () => {
      await expect(call(11)).rejects.toMatchObject({ code: 422 });
      expect(queued).not.toHaveBeenCalled();
    });

    it.each(['7', '10'])(
      'enqueues the right job for approved request %s',
      async (id) => {
        await expect(call(id)).resolves.toEqual({ generating: true });
        expect(queued).toHaveBeenCalledTimes(1);
        expect(queued).toHaveBeenCalledWith(queueAction, { id: Number(id) });
      }
    );

    it('keeps automatic approved generation without caller metadata', async () => {
      const completed = new Promise((resolve) => {
        queued.mockImplementationOnce((...args: any[]) => {
          resolve(args);
          return { job: { id: 'synthetic-job' } };
        });
      });
      await requests.generatePdfIfNeeded({
        id: 7,
        status: 'APPROVED',
        data: { format },
      });
      await expect(completed).resolves.toEqual([queueAction, { id: 7 }]);
    });
  });
});
