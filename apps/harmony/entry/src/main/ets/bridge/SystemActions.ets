import { pasteboard } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { bundleManager, common, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const LOG_DOMAIN = 0x0001;
const LOG_TAG = 'MotelySystemActions';

export class SystemActions {
  private context: common.UIAbilityContext | null = null;
  private clearTimerId: number | null = null;
  private base64: util.Base64Helper = new util.Base64Helper();
  /** 待取件的系统分享文件 */
  private pendingShared: Array<SharedFileItem> = [];

  init(ctx: common.UIAbilityContext): void {
    this.context = ctx;
  }

  getAppVersion(): string {
    try {
      const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      if (info.versionName && info.versionName.trim().length > 0) {
        return info.versionName.trim();
      }
    } catch (err) {
      hilog.warn(LOG_DOMAIN, LOG_TAG, '读取应用版本号失败: %{public}s', (err as Error).message);
    }
    return '0.2.2';
  }

  async openExternalUrl(rawUrl: string): Promise<void> {
    if (!this.context) {
      throw new Error('应用上下文尚未就绪');
    }
    const trimmed = rawUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error('仅支持打开 http 或 https 外部链接');
    }
    const want: Want = {
      action: 'ohos.want.action.viewData',
      entities: ['entity.system.browsable'],
      uri: trimmed,
    };
    await this.context.startAbility(want);
  }

  exitApp(): void {
    this.context?.terminateSelf().catch(() => {});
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

  /**
   * 弹出系统保存框把字节写入用户选择的位置。
   * 注意：
   * 1) DocumentSaveOptions 必须显式声明 fileSuffixChoices，否则系统会生成一个
   *    application/octet-stream 的无后缀文件，下载后无法被任何应用识别；
   * 2) 用户在选择框里改成已存在的文件名时系统会直接抛错，此时应回退为
   *    「文件名 (1).后缀」再试一次，而不是把错误抛回 Web 层。
   */
  async saveFileB64(filename: string, b64: string): Promise<boolean> {
    if (!this.context) {
      throw new Error('应用上下文尚未就绪');
    }
    const bytes = this.base64.decodeSync(b64);
    const safeName = sanitizeFilename(filename);
    const dotIdx = safeName.lastIndexOf('.');
    const stem = dotIdx > 0 ? safeName.slice(0, dotIdx) : safeName;
    const suffix = dotIdx > 0 && dotIdx < safeName.length - 1 ? safeName.slice(dotIdx) : '';

    const candidates: Array<string> = [safeName];
    for (let i = 1; i <= 8; i++) {
      candidates.push(`${stem} (${i})${suffix}`);
    }

    const savePicker = new picker.DocumentViewPicker(this.context);
    let lastErr: Error | null = null;
    for (let i = 0; i < candidates.length; i++) {
      const name = candidates[i];
      const options = new picker.DocumentSaveOptions();
      options.newFileNames = [name];
      // 未声明后缀时系统不会按扩展名生成文件类型，部分设备直接拒写
      if (suffix.length > 1) {
        options.fileSuffixChoices = [suffix];
      }

      let uris: Array<string> = [];
      try {
        uris = await savePicker.save(options);
      } catch (err) {
        lastErr = err as Error;
        hilog.warn(LOG_DOMAIN, LOG_TAG, '保存框返回失败: %{public}s', lastErr.message);
        // 文件名冲突（或上次遗留的目录项）时换一个名字重试；用户取消则不再重试
        if (isRetryableSaveError(lastErr.message)) {
          continue;
        }
        throw lastErr;
      }
      if (!uris || uris.length === 0) {
        // 用户主动取消
        return false;
      }

      try {
        this.writeBytesToUri(uris[0], bytes);
        return true;
      } catch (err) {
        lastErr = err as Error;
        hilog.error(LOG_DOMAIN, LOG_TAG, '写入目标文件失败: %{public}s', lastErr.message);
        if (isRetryableSaveError(lastErr.message)) {
          continue;
        }
        throw lastErr;
      }
    }
    throw lastErr !== null ? lastErr : new Error('保存文件失败');
  }

  private writeBytesToUri(uri: string, bytes: Uint8Array): void {
    const file = fileIo.openSync(uri, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      fileIo.writeSync(file.fd, copy.buffer);
    } finally {
      fileIo.closeSync(file);
    }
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

  /**
   * 打开分享 URI。
   * 媒体库 URI（file://media/Photo/...）需要 ohos.permission.READ_IMAGEVIDEO 权限，
   * 拿到授权后 fs 模块即可直接打开，无需额外的媒体库接口。
   */
  private openSharedUri(uri: string): fileIo.File | null {
    try {
      return fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
    } catch (err) {
      const msg = (err as Error).message;
      hilog.warn(LOG_DOMAIN, LOG_TAG, '打开分享 URI 失败: %{public}s', msg);
      return null;
    }
  }

  /**
   * 接收系统分享的文件：立刻复制到应用缓存目录。
   * 分享方给的临时授权只在分享瞬间有效，必须当场落地，否则后续读取会失败。
   */
  async enqueueSharedFile(uri: string, sharedFd?: number): Promise<void> {
    if (!this.context) {
      throw new Error('应用上下文尚未就绪');
    }
    const cacheDir = `${this.context.cacheDir}/web_uploads`;
    try {
      if (!fileIo.accessSync(cacheDir)) {
        fileIo.mkdirSync(cacheDir, true);
      }
    } catch {
      fileIo.mkdirSync(cacheDir, true);
    }

    const baseName = extractFilenameFromUri(uri, `shared_${Date.now()}`);
    const destPath = `${cacheDir}/shared_${Date.now()}_${sanitizeFilename(baseName)}`;

    let buffer: ArrayBuffer = new ArrayBuffer(0);
    let srcFile: fileIo.File | null = null;
    try {
      if (sharedFd !== undefined && sharedFd >= 0) {
        // 发送方直接传了文件描述符
        const stat = fileIo.statSync(sharedFd);
        buffer = new ArrayBuffer(stat.size);
        fileIo.readSync(sharedFd, buffer);
      } else {
        srcFile = this.openSharedUri(uri);
        if (!srcFile) {
          throw new Error(`无法打开分享文件: ${uri}`);
        }
        const stat = fileIo.statSync(srcFile.fd);
        buffer = new ArrayBuffer(stat.size);
        fileIo.readSync(srcFile.fd, buffer);
      }
      const dstFile = fileIo.openSync(destPath, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(dstFile.fd, buffer);
      } finally {
        fileIo.closeSync(dstFile);
      }
    } finally {
      if (srcFile) {
        try {
          fileIo.closeSync(srcFile);
        } catch {
          // ignore
        }
      }
    }
    let mime = guessMimeByName(baseName);
    if (mime === 'application/octet-stream' && uri.indexOf('media/Photo') >= 0) {
      // 媒体库 URI 的末段可能没有扩展名，按图片处理
      mime = 'image/jpeg';
    }
    this.pendingShared.push({
      path: destPath,
      name: baseName,
      mime: mime,
      size: buffer.byteLength,
    });
    hilog.info(LOG_DOMAIN, LOG_TAG, '已缓存分享文件: %{public}s (%{public}d 字节)', baseName, buffer.byteLength);
  }

  /**
   * 预览当前待处理的分享文件元数据（不移除队列，供前端弹出目标选择框）
   */
  peekPendingShared(): Array<PendingSharedMeta> {
    const out: Array<PendingSharedMeta> = [];
    for (let i = 0; i < this.pendingShared.length; i++) {
      const item = this.pendingShared[i];
      out.push({
        name: item.name,
        mime: item.mime,
        size: item.size,
      });
    }
    return out;
  }

  /**
   * 取消分享时清空待处理队列并清理缓存文件
   */
  clearPendingShared(): void {
    const items = this.pendingShared.splice(0, this.pendingShared.length);
    for (let i = 0; i < items.length; i++) {
      this.removeCachedFile(items[i].path);
    }
  }

  /**
   * 取出全部待处理的分享文件（清空队列）。
   * 由原生侧直接上传，避免把大文件转成 base64 再跨 JS 桥传回来。
   */
  takePendingShared(): Array<SharedFileItem> {
    return this.pendingShared.splice(0, this.pendingShared.length);
  }

  /** 读取缓存文件内容 */
  readFileBytes(path: string): Uint8Array {
    const file = fileIo.openSync(path, fileIo.OpenMode.READ_ONLY);
    try {
      const stat = fileIo.statSync(file.fd);
      const buffer = new ArrayBuffer(stat.size);
      fileIo.readSync(file.fd, buffer);
      return new Uint8Array(buffer);
    } finally {
      try {
        fileIo.closeSync(file);
      } catch {
        // ignore
      }
    }
  }

  /** 删除缓存文件 */
  removeCachedFile(path: string): void {
    try {
      fileIo.unlinkSync(path);
    } catch {
      // 缓存清理失败不影响主流程
    }
  }
}

export interface SharedFileItem {
  path: string;
  name: string;
  mime: string;
  size: number;
}

export interface PendingSharedMeta {
  name: string;
  mime: string;
  size: number;
}

/** 分享文件的常见 MIME 推断（ArkTS 不允许未声明类型的对象字面量，故用分支实现） */
function guessMimeByName(name: string): string {
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx < 0 || dotIdx === name.length - 1) {
    return 'application/octet-stream';
  }
  const ext = name.slice(dotIdx + 1).toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'bmp') return 'image/bmp';
  if (ext === 'heic') return 'image/heic';
  if (ext === 'svg') return 'image/svg+xml';
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'txt') return 'text/plain';
  if (ext === 'md') return 'text/markdown';
  if (ext === 'csv') return 'text/csv';
  if (ext === 'json') return 'application/json';
  if (ext === 'zip') return 'application/zip';
  if (ext === 'mp4') return 'video/mp4';
  if (ext === 'mov') return 'video/quicktime';
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'doc') return 'application/msword';
  if (ext === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === 'xls') return 'application/vnd.ms-excel';
  if (ext === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  return 'application/octet-stream';
}

function sanitizeFilename(raw: string): string {
  const cleaned = raw.trim().replace(/[/\\:*?"<>|\r\n]/g, '_');
  return cleaned.length > 0 ? cleaned : 'motely-export.bin';
}

/** 目标文件已存在 / 目录项冲突 / 无权限落盘等可换名重试的错误 */
function isRetryableSaveError(message: string): boolean {
  const m = (message || '').toLowerCase();
  if (m.length === 0) {
    return false;
  }
  if (m.indexOf('cancel') >= 0 || m.indexOf('canceled') >= 0 || m.indexOf('cancelled') >= 0) {
    return false;
  }
  return (
    m.indexOf('exist') >= 0 ||
    m.indexOf('13900015') >= 0 ||
    m.indexOf('13900011') >= 0 ||
    m.indexOf('out of memory') >= 0 ||
    m.indexOf('already') >= 0 ||
    m.indexOf('permission') >= 0 ||
    m.indexOf('denied') >= 0 ||
    m.indexOf('fail') >= 0
  );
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
