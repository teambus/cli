/** Where the token is kept. Tests use one in memory. */
export interface SecretStore {
  get(account: string): Promise<string | undefined>;
  set(account: string, secret: string): Promise<void>;
  remove(account: string): Promise<void>;
}

export class NoSecretStore extends Error {
  override name = 'NoSecretStore';
}

const SERVICE = 'team-bus';

/** The credential store of the operating system: Credential Manager, Keychain, or Secret Service. There is no fallback to a file. */
export function systemStore(): SecretStore {
  async function use<T>(account: string, work: (entry: import('@napi-rs/keyring').AsyncEntry) => Promise<T>): Promise<T> {
    try {
      // Loaded only when needed: it is a native module, and does not exist for every system.
      const { AsyncEntry } = await import('@napi-rs/keyring');
      // Named for Linux: without a keyring the library would use the memory of the kernel, which is lost at a restart.
      return await work(new AsyncEntry(SERVICE, account, { linux: { store: 'secret-service' } }));
    } catch (error) {
      throw new NoSecretStore('The credential store of this computer cannot be used.', { cause: error });
    }
  }
  return {
    get: (account) => use(account, async (entry) => (await entry.getPassword()) ?? undefined),
    set: (account, secret) => use(account, (entry) => entry.setPassword(secret)),
    remove: (account) => use(account, async (entry) => void (await entry.deletePassword())),
  };
}
