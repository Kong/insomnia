import { services } from 'insomnia-data';
import { describe, expect, it } from 'vitest';

describe('client certificate name', () => {
  it('keeps the name on create and update', async () => {
    const created = await services.clientCertificate.create({
      parentId: 'wrk_1',
      host: 'localhost',
      name: 'Staging cert',
    });
    expect(created.name).toBe('Staging cert');

    const updated = await services.clientCertificate.update(created, { name: 'Production cert' });
    expect(updated.name).toBe('Production cert');
    expect((await services.clientCertificate.getById(created._id))?.name).toBe('Production cert');
  });

  it('does not add a name to certificates created without one', async () => {
    const created = await services.clientCertificate.create({ parentId: 'wrk_1', host: 'localhost' });
    expect(created).not.toHaveProperty('name');
  });
});
