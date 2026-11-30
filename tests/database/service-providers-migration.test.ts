import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { isUniqueConstraintViolation } from '@nocobase/db';
import { expect } from 'vitest';

const collection = 'infraServiceProviders';
describeMigration('202611290001_create_infra_service_providers', {
  sources: [
    {
      packageName: 'service-providers-test',
      directory: path.resolve(
        import.meta.dirname,
        '../../database/main/migrations',
      ),
    },
  ],
  up: async ({ connection, expectCollection }) => {
    const providers = await expectCollection(collection).toExist();
    expect(providers.primaryKey).toEqual(['id']);
    await expectCollection(collection).toHaveField('name', { nullable: false });
    await expectCollection(collection).toHaveField('website', {
      nullable: true,
    });
    const insert = (id: string) =>
      connection.query
        .insertInto(collection)
        .values({
          id,
          name: 'Example Network',
          website: null,
          notes: null,
          updatedAt: new Date(),
        })
        .execute();
    await insert('1956af3f-83ed-4192-815b-17bc7d1acae6');
    let duplicate: unknown;
    try {
      await insert('2cdc0717-1095-473d-a00e-7d4f52dc1e82');
    } catch (error) {
      duplicate = error;
    }
    expect(isUniqueConstraintViolation(duplicate)).toBe(true);
  },
  down: async ({ expectCollection }) => {
    await expectCollection(collection).not.toExist();
  },
});
