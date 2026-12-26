import {
  clearPersistedOperation,
  persistOperation,
  readPersistedOperation,
  type OperationStorage,
} from './upload-operation-persistence';

class MemoryOperationStorage implements OperationStorage {
  private values = new Map<string, string>();

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }
}

describe('persisted DMS operation state', () => {
  it('restores an operation after recreating the browser-side storage wrapper', () => {
    const firstPage = new MemoryOperationStorage();
    const saved = {
      operationId: 'op-1',
      documentId: 'doc-1',
      storagePath: 'doc-1/op-1-file.pdf',
      retryAt: 'register',
    };
    persistOperation(firstPage, 'upload', saved);

    const reloadedPage = new MemoryOperationStorageProxy(firstPage);
    expect(readPersistedOperation(reloadedPage, 'upload')).toEqual(saved);
  });

  it('removes the recovery record only after successful reconciliation', () => {
    const storage = new MemoryOperationStorage();
    persistOperation(storage, 'upload', { operationId: 'op-1' });
    clearPersistedOperation(storage, 'upload');

    expect(readPersistedOperation(storage, 'upload')).toBeNull();
  });
});

class MemoryOperationStorageProxy implements OperationStorage {
  constructor(private readonly source: OperationStorage) {}

  getItem(key: string) {
    return this.source.getItem(key);
  }

  setItem(key: string, value: string) {
    this.source.setItem(key, value);
  }

  removeItem(key: string) {
    this.source.removeItem(key);
  }
}
