import { ServiceBroker } from 'moleculer';

process.env.DB_CONNECTION =
  'postgres://synthetic:synthetic@127.0.0.1:1/synthetic';

describe('tenant contact updates', () => {
  let service: any;

  beforeAll(async () => {
    // Load the enum owner first, as the normal service loader does.
    await import('../../services/users.service');
    const { default: TenantsService } = await import(
      '../../services/tenants.service'
    );
    const broker = new ServiceBroker({ logger: false });
    service = broker.createService(TenantsService as any);
    // No broker start: these tests never open a database connection.
  });

  it('forwards only the editable company/contact fields', async () => {
    const call = jest.fn().mockResolvedValue({ id: 17 });
    const action = service.schema.actions.updateDetails;
    expect(action).toBeDefined();
    await action.handler({
      params: {
        id: 17,
        name: 'Synthetic company',
        email: 'synthetic@example.invalid',
        phone: 'synthetic-phone',
        code: 'synthetic-code',
        authGroup: 100,
        authGroupId: 101,
        createdBy: 102,
        deletedAt: '2020-01-01',
      },
      call,
    });
    expect(call).toHaveBeenCalledWith('tenants.update', {
      id: 17,
      name: 'Synthetic company',
      email: 'synthetic@example.invalid',
      phone: 'synthetic-phone',
      code: 'synthetic-code',
    });
    expect(service.schema.actions.update.rest).toBeNull();
    expect(action.rest).toBe('PATCH /:id');
    expect(action.types).toEqual(['ADMIN', 'TENANT_ADMIN']);
  });
});
