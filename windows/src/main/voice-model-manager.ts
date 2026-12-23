import { createHash } from 'node:crypto';
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { VoiceModelState } from '../shared/voice';

export interface VoiceModelFileSpec {
    readonly name: string;
    readonly expectedBytes: number;
    readonly sha256: string;
}

export interface VoiceModelPaths {
    readonly directory: string;
    readonly encoder: string;
    readonly decoder: string;
    readonly joiner: string;
    readonly tokens: string;
}

export const VOICE_MODEL_SPEC = {
    id: 'sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20',
    displayName: '中英双语流式语音模型（Zipformer int8）',
    estimatedSizeMB: 190,
    files: [
        {
            name: 'tokens.txt',
            expectedBytes: 56_317,
            sha256: 'a8e0e4ec53810e433789b54a5c0134a7eaa2ffca595a6334d54c00da858841d3',
        },
        {
            name: 'joiner-epoch-99-avg-1.int8.onnx',
            expectedBytes: 3_228_404,
            sha256: '1ed689c5ed19dbaa725d9d191bb4822b5f4855a39e1ffd28cbc1f340d25b2ee0',
        },
        {
            name: 'decoder-epoch-99-avg-1.onnx',
            expectedBytes: 13_876_452,
            sha256: '2e3b5ec371f8899ee6acd829fd753ba45772df57a91bdf37cde3136354e7db7d',
        },
        {
            name: 'encoder-epoch-99-avg-1.int8.onnx',
            expectedBytes: 181_895_032,
            sha256: '8fa764187a261844f859d7143ebaa563af5d10adfece4c18a8f414c88cba2a9b',
        },
    ] as readonly VoiceModelFileSpec[],
    defaultMirrors: [
        'https://download.gd306.cn/t-cube/voice-models/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20',
        'https://modelscope.cn/models/pengzhendong/sherpa-onnx-streaming-zipformer-bilingual-zh-en/resolve/master',
        'https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20/resolve/main',
    ] as readonly string[],
} as const;

export const VOICE_MODEL_TOTAL_BYTES = VOICE_MODEL_SPEC.files.reduce((sum, item) => sum + item.expectedBytes, 0);

export interface VoiceModelManagerOptions {
    baseDirectory: string;
    runtimeAvailable: () => boolean;
    fetchImpl?: typeof fetch;
    mirrors?: readonly string[];
    verifyChecksums?: boolean;
    onStateChanged?: (state: VoiceModelState) => void;
}

export class VoiceModelManager {
    readonly modelDirectory: string;
    private readonly runtimeAvailable: () => boolean;
    private readonly fetchImpl: typeof fetch;
    private readonly mirrors: readonly string[];
    private readonly verifyChecksums: boolean;
    private readonly onStateChanged?: (state: VoiceModelState) => void;
    private activeAbort: AbortController | null = null;
    private activeDownload: Promise<VoiceModelState> | null = null;
    private state: VoiceModelState;

    constructor(options: VoiceModelManagerOptions) {
        this.modelDirectory = path.join(options.baseDirectory, 'voice-models', VOICE_MODEL_SPEC.id);
        this.runtimeAvailable = options.runtimeAvailable;
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.verifyChecksums = options.verifyChecksums ?? true;
        const envMirror = process.env.TCUBE_VOICE_MODEL_BASE_URL?.trim();
        this.mirrors = options.mirrors
            ?? (envMirror ? [envMirror.replace(/\/+$/, ''), ...VOICE_MODEL_SPEC.defaultMirrors] : VOICE_MODEL_SPEC.defaultMirrors);
        this.onStateChanged = options.onStateChanged;
        this.state = {
            modelId: VOICE_MODEL_SPEC.id,
            displayName: VOICE_MODEL_SPEC.displayName,
            estimatedSizeMB: VOICE_MODEL_SPEC.estimatedSizeMB,
            status: 'notInstalled',
            downloadedBytes: 0,
            totalBytes: VOICE_MODEL_TOTAL_BYTES,
            installedSizeBytes: 0,
            modelDirectory: this.modelDirectory,
            runtimeAvailable: this.runtimeAvailable(),
        };
    }

    getState(): VoiceModelState {
        return { ...this.state, runtimeAvailable: this.runtimeAvailable() };
    }

    async refresh(): Promise<VoiceModelState> {
        if (this.activeDownload) return this.getState();
        const inspected = await this.inspectInstalledFiles();
        this.updateState({
            status: inspected.complete ? 'installed' : 'notInstalled',
            downloadedBytes: inspected.complete ? inspected.totalBytes : 0,
            totalBytes: inspected.complete ? inspected.totalBytes : VOICE_MODEL_TOTAL_BYTES,
            installedSizeBytes: inspected.complete ? inspected.totalBytes : 0,
            currentFile: undefined,
            error: undefined,
        });
        return this.getState();
    }

    async resolveInstalledPaths(): Promise<VoiceModelPaths | null> {
        const inspected = await this.inspectInstalledFiles();
        if (!inspected.complete) return null;
        return {
            directory: this.modelDirectory,
            tokens: path.join(this.modelDirectory, 'tokens.txt'),
            joiner: path.join(this.modelDirectory, 'joiner-epoch-99-avg-1.int8.onnx'),
            decoder: path.join(this.modelDirectory, 'decoder-epoch-99-avg-1.onnx'),
            encoder: path.join(this.modelDirectory, 'encoder-epoch-99-avg-1.int8.onnx'),
        };
    }

    async download(): Promise<VoiceModelState> {
        if (this.activeDownload) return this.activeDownload;
        const installed = await this.inspectInstalledFiles();
        if (installed.complete) {
            return this.refresh();
        }

        const controller = new AbortController();
        this.activeAbort = controller;
        const task = this.runDownload(controller.signal).finally(() => {
            if (this.activeAbort === controller) this.activeAbort = null;
            if (this.activeDownload === task) this.activeDownload = null;
        });
        this.activeDownload = task;
        return task;
    }

    async cancelDownload(): Promise<VoiceModelState> {
        if (this.activeAbort) {
            this.activeAbort.abort();
            await this.activeDownload?.catch(() => {});
        }
        return this.refresh();
    }

    async importFromDirectory(sourceDir: string): Promise<VoiceModelState> {
        if (this.activeDownload) {
            throw new Error('正在下载语音模型，请先取消后再导入。');
        }
        for (const file of VOICE_MODEL_SPEC.files) {
            const candidate = path.join(sourceDir, file.name);
            let info;
            try {
                info = await stat(candidate);
            } catch {
                throw new Error(`所选目录缺少必需的模型文件：${file.name}`);
            }
            if (!info.isFile() || info.size < 1024) {
                throw new Error(`模型文件无效或损坏：${file.name}`);
            }
        }
        await mkdir(this.modelDirectory, { recursive: true });
        for (const file of VOICE_MODEL_SPEC.files) {
            const src = path.join(sourceDir, file.name);
            const dest = path.join(this.modelDirectory, file.name);
            const temp = `${dest}.tmp`;
            await copyFile(src, temp);
            await rename(temp, dest);
        }
        return this.refresh();
    }

    async deleteModel(): Promise<VoiceModelState> {
        await this.cancelDownload();
        await rm(this.modelDirectory, { recursive: true, force: true });
        return this.refresh();
    }

    private async runDownload(signal: AbortSignal): Promise<VoiceModelState> {
        await mkdir(this.modelDirectory, { recursive: true });
        let completedBytes = 0;

        this.updateState({
            status: 'downloading',
            downloadedBytes: 0,
            totalBytes: VOICE_MODEL_TOTAL_BYTES,
            currentFile: VOICE_MODEL_SPEC.files[0].name,
            error: undefined,
        });

        try {
            for (const file of VOICE_MODEL_SPEC.files) {
                if (signal.aborted) throw new Error('下载已取消。');
                const destPath = path.join(this.modelDirectory, file.name);
                const existing = await this.existingValidFileSize(destPath, file.expectedBytes);
                if (existing !== null) {
                    completedBytes += existing;
                    this.updateState({
                        status: 'downloading',
                        downloadedBytes: completedBytes,
                        totalBytes: VOICE_MODEL_TOTAL_BYTES,
                        currentFile: file.name,
                    });
                    continue;
                }

                const downloaded = await this.downloadFileWithMirrors(file, destPath, signal, (fileLoaded) => {
                    this.updateState({
                        status: 'downloading',
                        downloadedBytes: completedBytes + fileLoaded,
                        totalBytes: Math.max(VOICE_MODEL_TOTAL_BYTES, completedBytes + fileLoaded),
                        currentFile: file.name,
                    });
                });
                completedBytes += downloaded;
            }

            const inspected = await this.inspectInstalledFiles();
            if (!inspected.complete) {
                throw new Error('语音模型校验不完整，请重试下载。');
            }
            this.updateState({
                status: 'installed',
                downloadedBytes: inspected.totalBytes,
                totalBytes: inspected.totalBytes,
                installedSizeBytes: inspected.totalBytes,
                currentFile: undefined,
                error: undefined,
            });
            return this.getState();
        } catch (error) {
            if (signal.aborted) {
                await this.cleanupTempFiles();
                this.updateState({
                    status: 'notInstalled',
                    downloadedBytes: 0,
                    totalBytes: VOICE_MODEL_TOTAL_BYTES,
                    currentFile: undefined,
                    error: undefined,
                });
                return this.getState();
            }
            await this.cleanupTempFiles();
            const message = error instanceof Error ? error.message : String(error);
            this.updateState({
                status: 'error',
                currentFile: undefined,
                error: `语音模型下载失败：${message}`,
            });
            return this.getState();
        }
    }

    private async downloadFileWithMirrors(
        file: VoiceModelFileSpec,
        destPath: string,
        signal: AbortSignal,
        onProgress: (loadedBytes: number) => void,
    ): Promise<number> {
        let lastError: unknown;
        for (const base of this.mirrors) {
            if (signal.aborted) throw new Error('下载已取消。');
            const url = `${base.replace(/\/+$/, '')}/${file.name}`;
            const tempPath = `${destPath}.tmp`;
            await rm(tempPath, { force: true }).catch(() => {});
            try {
                const response = await this.fetchImpl(url, { redirect: 'follow', signal });
                if (!response.ok || !response.body) {
                    throw new Error(`HTTP ${response.status}`);
                }
                let loaded = 0;
                let lastReported = 0;
                const hash = this.verifyChecksums ? createHash('sha256') : null;
                const reader = response.body.getReader();
                const nodeStream = new Readable({
                    async read() {
                        try {
                            const { done, value } = await reader.read();
                            if (done) {
                                this.push(null);
                                return;
                            }
                            loaded += value.byteLength;
                            hash?.update(value);
                            if (loaded - lastReported >= 256 * 1024) {
                                lastReported = loaded;
                                onProgress(loaded);
                            }
                            this.push(Buffer.from(value));
                        } catch (err) {
                            this.destroy(err instanceof Error ? err : new Error(String(err)));
                        }
                    },
                });
                const fileStream = createWriteStream(tempPath);
                await pipeline(nodeStream, fileStream);
                onProgress(loaded);
                const info = await stat(tempPath);
                if (info.size < 1024) {
                    throw new Error(`文件 ${file.name} 体积异常（${info.size} 字节）。`);
                }
                if (hash) {
                    const actualDigest = hash.digest('hex');
                    if (actualDigest !== file.sha256) {
                        throw new Error(`文件 ${file.name} 校验和不匹配。`);
                    }
                }
                await rename(tempPath, destPath);
                return info.size;
            } catch (error) {
                await rm(tempPath, { force: true }).catch(() => {});
                if (signal.aborted) throw new Error('下载已取消。');
                lastError = error;
            }
        }
        throw lastError instanceof Error ? lastError : new Error(`无法下载 ${file.name}`);
    }

    private async existingValidFileSize(filePath: string, expectedBytes: number): Promise<number | null> {
        try {
            const info = await stat(filePath);
            if (!info.isFile()) return null;
            // Require at least 80% of expected size to guard against truncated files while allowing minor revisions.
            const minBytes = Math.min(1024, Math.floor(expectedBytes * 0.8));
            if (info.size < minBytes) return null;
            return info.size;
        } catch {
            return null;
        }
    }

    private async inspectInstalledFiles(): Promise<{ complete: boolean; totalBytes: number }> {
        let total = 0;
        for (const file of VOICE_MODEL_SPEC.files) {
            const size = await this.existingValidFileSize(path.join(this.modelDirectory, file.name), file.expectedBytes);
            if (size === null) return { complete: false, totalBytes: 0 };
            total += size;
        }
        return { complete: true, totalBytes: total };
    }

    private async cleanupTempFiles(): Promise<void> {
        for (const file of VOICE_MODEL_SPEC.files) {
            await rm(path.join(this.modelDirectory, `${file.name}.tmp`), { force: true }).catch(() => {});
        }
    }

    private updateState(patch: Partial<VoiceModelState>): void {
        this.state = {
            ...this.state,
            ...patch,
            runtimeAvailable: this.runtimeAvailable(),
        };
        this.onStateChanged?.(this.getState());
    }
}
