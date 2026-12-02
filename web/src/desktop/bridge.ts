export interface DesktopInfo {
  os: string;
  version: string;
  shortcut: string;
  shortcut_registered: boolean;
}

interface TauriInternals {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

function getTauriInternals(): TauriInternals | null {
  const w = window as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return w.__TAURI_INTERNALS__ ?? null;
}

export function isDesktopApp(): boolean {
  return getTauriInternals() !== null;
}

export async function desktopInvoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const tauri = getTauriInternals();
  if (!tauri) {
    throw new Error('当前非 Tauri 桌面客户端环境');
  }
  return tauri.invoke<T>(cmd, args);
}

export async function getDesktopInfo(): Promise<DesktopInfo | null> {
  if (!isDesktopApp()) return null;
  try {
    return await desktopInvoke<DesktopInfo>('get_desktop_info');
  } catch {
    return null;
  }
}

export async function keychainSet(account: string, secret: string): Promise<void> {
  await desktopInvoke<void>('keychain_set', { account, secret });
}

export async function keychainGet(account: string): Promise<string | null> {
  if (!isDesktopApp()) return null;
  try {
    return await desktopInvoke<string | null>('keychain_get', { account });
  } catch {
    return null;
  }
}

export async function keychainDelete(account: string): Promise<void> {
  if (!isDesktopApp()) return;
  try {
    await desktopInvoke<void>('keychain_delete', { account });
  } catch {
    /* ignore */
  }
}
