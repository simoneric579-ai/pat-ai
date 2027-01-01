// Minimal Cloudflare Durable Object interfaces for strict TypeScript checking.
// Runtime implementations are supplied by the Workers platform.
interface DurableObject {
  fetch(request: Request): Promise<Response>;
}
interface DurableObjectId {}
interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}
interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}
interface DurableObjectStorageTransaction {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T = unknown>(key: string, value: T, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<boolean>;
}
interface DurableObjectStorage extends DurableObjectStorageTransaction {
  transaction<T>(closure: (txn: DurableObjectStorageTransaction) => Promise<T>): Promise<T>;
}
interface DurableObjectState {
  storage: DurableObjectStorage;
}
