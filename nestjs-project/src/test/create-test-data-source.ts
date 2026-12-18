import { DataSource, EntitySchema, MigrationInterface } from 'typeorm';

interface TestDataSourceOptions {
  synchronize?: boolean;
  migrations?: (new () => MigrationInterface)[];
}

export function createTestDataSource(
  // TypeORM's entity list is typed with Function. The project keeps that signature.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  entities: (Function | string | EntitySchema<any>)[],
  options: TestDataSourceOptions = {},
): DataSource {
  const { synchronize = true, migrations } = options;
  return new DataSource({
    type: 'postgres',
    host: process.env.DB_HOST ?? 'db',
    port: Number(process.env.DB_PORT ?? 5432),
    username: process.env.DB_USERNAME ?? 'streamtube',
    password: process.env.DB_PASSWORD ?? 'streamtube',
    database: process.env.DB_DATABASE ?? 'streamtube',
    entities,
    synchronize,
    ...(migrations !== undefined && { migrations, migrationsRun: false }),
  });
}

export async function cleanAllTables(dataSource: DataSource): Promise<void> {
  const tables = [
    'videos',
    'refresh_tokens',
    'verification_tokens',
    'channels',
    'users',
  ];
  for (const table of tables) {
    const rows = await dataSource.query(`SELECT to_regclass($1) AS name`, [
      `public.${table}`,
    ]);
    if (rows[0]?.name) {
      await dataSource.query(`DELETE FROM "${table}"`);
    }
  }
}
