export interface OperationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function readPersistedOperation<T>(
  storage: OperationStorage,
  key: string,
): T | null {
  try {
    const value = storage.getItem(key);
    return value ? (JSON.parse(value) as T) : null;
  } catch {
    return null;
  }
}

export function persistOperation<T>(
  storage: OperationStorage,
  key: string,
  operation: T,
): void {
  storage.setItem(key, JSON.stringify(operation));
}

export function clearPersistedOperation(storage: OperationStorage, key: string): void {
  storage.removeItem(key);
}

export function browserOperationStorage(): OperationStorage | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

export function fileFingerprint(file: {
  name: string;
  size: number;
  type: string;
  lastModified: number;
}): string {
  return JSON.stringify([
    file.name,
    file.size,
    file.type,
    file.lastModified,
  ]);
}
