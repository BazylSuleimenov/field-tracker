// Пересоздаёт локальную тестовую БД: заглушки Supabase + все миграции.
import { rebuildDatabase, TEST_URL } from '../tests/local/db';

rebuildDatabase()
  .then(() => console.log(`Локальная БД готова: ${TEST_URL}`))
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
