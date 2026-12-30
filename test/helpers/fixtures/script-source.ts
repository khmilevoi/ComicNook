import { basename } from 'node:path';

type RecordName = { name: string };
const prefix: string = 'test/';

export async function label(record: RecordName): Promise<string> {
  return prefix + basename(record.name);
}

export { prefix };
