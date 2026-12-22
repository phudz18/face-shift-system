import { AsyncLocalStorage } from 'node:async_hooks';

export interface TenantContextStore {
  tenantId?: string;
  userId?: string;
  branchId?: string;
  correlationId?: string;
  ipAddress?: string;
}

class TenantContextManager {
  private readonly storage = new AsyncLocalStorage<TenantContextStore>();

  run<T>(store: TenantContextStore, callback: () => T): T {
    return this.storage.run(store, callback);
  }

  getStore(): TenantContextStore | undefined {
    return this.storage.getStore();
  }

  set(partial: Partial<TenantContextStore>): void {
    const store = this.storage.getStore();
    if (store) {
      Object.assign(store, partial);
    }
  }

  getTenantId(): string | undefined {
    return this.storage.getStore()?.tenantId;
  }

  getUserId(): string | undefined {
    return this.storage.getStore()?.userId;
  }

  getBranchId(): string | undefined {
    return this.storage.getStore()?.branchId;
  }

  getCorrelationId(): string | undefined {
    return this.storage.getStore()?.correlationId;
  }

  getIpAddress(): string | undefined {
    return this.storage.getStore()?.ipAddress;
  }
}

export const TenantContext = new TenantContextManager();
