import { pasteboard } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const LOG_DOMAIN = 0x0001;
const LOG_TAG = 'MotelySystemActions';

export class SystemActions {
  private context: common.UIAbilityContext | null = null;
  private clearTimerId: number | null = null;
  private base64: util.Base64Helper = new util.Base64Helper();

  init(ctx: common.UIAbilityContext): void {
    this.context = ctx;
  }

  async copySecretWithTtl(text: string, ttlSecs: number): Promise<void> {
    const board = pasteboard.getSystemPasteboard();
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    await board.setData(data);

    if (this.clearTimerId !== null) {
      clearTimeout(this.clearTimerId);
      this.clearTimerId = null;
    }

    if (ttlSecs > 0) {
      this.clearTimerId = setTimeout(() => {
        this.clearTimerId = null;
        this.clearClipboard().catch((err: Error) => {
          hilog.debug(LOG_DOMAIN, LOG_TAG, '清理剪贴板失败: %{public}s', err.message);
        });
      }, ttlSecs * 1000);
    }
  }

  private async clearClipboard(): Promise<void> {
    // 直接清空剪贴板，避免申请敏感的 ohos.permission.READ_PASTEBOARD 权限
    const board = pasteboard.getSystemPasteboard();
    await board.clearData();
  }

  async saveFileB64(filename: string, b64: string): Promise<boolean> {
    if (!this.context) {
      throw new Error('应用上下文尚未就绪');
    }
    const bytes = this.base64.decodeSync(b64);
    const safeName = sanitizeFilename(filename);
    const savePicker = new picker.DocumentViewPicker(this.context);
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = [safeName];

    const uris = await savePicker.save(options);
    if (!uris || uris.length === 0) {
      return false;
    }
    const targetUri = uris[0];
    const file = fileIo.openSync(targetUri, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      fileIo.writeSync(file.fd, copy.buffer);
    } finally {
      fileIo.closeSync(file);
    }
    return true;
  }

  async selectFilesToCache(acceptTypes: Array<string>, allowMultiple: boolean): Promise<Array<string>> {
    if (!this.context) {
      return [];
    }
    const docPicker = new picker.DocumentViewPicker(this.context);
    const options = new picker.DocumentSelectOptions();
    options.maxSelectNumber = allowMultiple ? 20 : 1;
    if (acceptTypes.length > 0) {
      const normalized = normalizeAcceptSuffixes(acceptTypes);
      if (normalized.length > 0) {
        options.fileSuffixFilters = normalized;
      }
    }

    const uris = await docPicker.select(options);
    if (!uris || uris.length === 0) {
      return [];
    }

    const uploadTmpDir = `${this.context.cacheDir}/web_uploads`;
    try {
      if (!fileIo.accessSync(uploadTmpDir)) {
        fileIo.mkdirSync(uploadTmpDir, true);
      }
    } catch {
      fileIo.mkdirSync(uploadTmpDir, true);
    }

    const resultPaths: Array<string> = [];
    for (let i = 0; i < uris.length; i++) {
      const uri = uris[i];
      const baseName = extractFilenameFromUri(uri, `file_${Date.now()}_${i}`);
      const destPath = `${uploadTmpDir}/${Date.now()}_${i}_${sanitizeFilename(baseName)}`;
      const srcFile = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
      const dstFile = fileIo.openSync(destPath, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
      try {
        fileIo.copyFileSync(srcFile.fd, dstFile.fd);
        resultPaths.push(destPath);
      } finally {
        fileIo.closeSync(srcFile);
        fileIo.closeSync(dstFile);
      }
    }
    return resultPaths;
  }
}

function sanitizeFilename(raw: string): string {
  const cleaned = raw.trim().replace(/[/\\:*?"<>|\r\n]/g, '_');
  return cleaned.length > 0 ? cleaned : 'motely-export.bin';
}

function extractFilenameFromUri(uri: string, fallback: string): string {
  const decoded = decodeUriSafe(uri);
  const slashIdx = decoded.lastIndexOf('/');
  if (slashIdx >= 0 && slashIdx + 1 < decoded.length) {
    return decoded.slice(slashIdx + 1);
  }
  return fallback;
}

function decodeUriSafe(uri: string): string {
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

function normalizeAcceptSuffixes(acceptTypes: Array<string>): Array<string> {
  const suffixes: Array<string> = [];
  for (let i = 0; i < acceptTypes.length; i++) {
    const item = acceptTypes[i].trim().toLowerCase();
    if (item === '*/*' || item.length === 0) {
      return [];
    }
    if (item.startsWith('.')) {
      suffixes.push(item);
    } else if (item === 'image/*') {
      suffixes.push('.png,.jpg,.jpeg,.webp,.gif,.avif');
    }
  }
  if (suffixes.length === 0) {
    return [];
  }
  return [suffixes.join(',')];
}
