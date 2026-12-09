import { EventEmitter } from 'events';
import * as fs from 'fs/promises';
import * as path from 'path';

const SERVICE_NAME = 'HnH-Scheduler';

export interface CredentialSecret {
  username: string;
  password: string;
}

/** Where account passwords live: the OS keychain on a desktop, a locked-down file on a server. */
export interface SecretVault extends EventEmitter {
  setSecret(credentialId: string, secret: CredentialSecret): Promise<void>;
  getSecret(credentialId: string): Promise<CredentialSecret | null>;
  deleteSecret(credentialId: string): Promise<void>;
  isFallbackMode(): boolean;
}

/** The desktop vault: the OS keychain through keytar. keytar is loaded on first use, so code that never
 *  touches it (the server) runs without the native module. */
export class CredentialVault extends EventEmitter implements SecretVault {
  private fallbackMode = false;
  private keytar: typeof import('keytar') | null = null;

  constructor() {
    super();
    this.checkKeytarAvailability();
  }

  private kt(): typeof import('keytar') {
    if (!this.keytar) {
      this.keytar = require('keytar');
    }
    return this.keytar!;
  }

  private async checkKeytarAvailability(): Promise<void> {
    try {
      // Test if keytar is working
      await this.kt().findCredentials(SERVICE_NAME);
      this.fallbackMode = false;
    } catch (error) {
      console.warn('Keytar not available, entering fallback mode:', error);
      this.fallbackMode = true;
      this.emit('fallback-mode', true);
    }
  }

  async setSecret(credentialId: string, secret: CredentialSecret): Promise<void> {
    if (this.fallbackMode) {
      // In fallback mode, we don't store secrets
      console.warn('Cannot store secrets in fallback mode');
      return;
    }

    try {
      const serialized = JSON.stringify(secret);
      await this.kt().setPassword(SERVICE_NAME, credentialId, serialized);
    } catch (error) {
      console.error('Failed to store credential:', error);
      throw new Error('Failed to store credential securely');
    }
  }

  async getSecret(credentialId: string): Promise<CredentialSecret | null> {
    if (this.fallbackMode) {
      // In fallback mode, return null so UI will prompt for credentials
      return null;
    }

    try {
      const stored = await this.kt().getPassword(SERVICE_NAME, credentialId);
      if (!stored) {
        return null;
      }

      return JSON.parse(stored) as CredentialSecret;
    } catch (error) {
      console.error('Failed to retrieve credential:', error);
      return null;
    }
  }

  async deleteSecret(credentialId: string): Promise<void> {
    if (this.fallbackMode) {
      return;
    }

    try {
      await this.kt().deletePassword(SERVICE_NAME, credentialId);
    } catch (error) {
      console.error('Failed to delete credential:', error);
      // Don't throw - deletion failure shouldn't block other operations
    }
  }

  isFallbackMode(): boolean {
    return this.fallbackMode;
  }
}

/**
 * The server vault: secrets.json, readable by the service's own user only (mode 600). A server has no
 * keychain, and the scheduler must be able to log in unattended, so the passwords are stored as they are.
 */
export class FileVault extends EventEmitter implements SecretVault {
  private secrets: Record<string, CredentialSecret> = {};
  private loaded = false;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {
    super();
  }

  private async load(): Promise<void> {
    if (this.loaded) {
      return;
    }
    try {
      this.secrets = JSON.parse(await fs.readFile(this.filePath, 'utf-8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      this.secrets = {};
    }
    this.loaded = true;
  }

  private save(): Promise<void> {
    const body = JSON.stringify(this.secrets, null, 2);
    this.writing = this.writing.then(async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      await fs.writeFile(tmp, body, { encoding: 'utf-8', mode: 0o600 });
      await fs.chmod(tmp, 0o600);
      await fs.rename(tmp, this.filePath);
    });
    return this.writing;
  }

  async setSecret(credentialId: string, secret: CredentialSecret): Promise<void> {
    await this.load();
    this.secrets[credentialId] = { username: secret.username, password: secret.password };
    await this.save();
  }

  async getSecret(credentialId: string): Promise<CredentialSecret | null> {
    await this.load();
    return this.secrets[credentialId] ?? null;
  }

  async deleteSecret(credentialId: string): Promise<void> {
    await this.load();
    if (credentialId in this.secrets) {
      delete this.secrets[credentialId];
      await this.save();
    }
  }

  isFallbackMode(): boolean {
    return false;
  }
}
