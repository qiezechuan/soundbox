import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { ChevronLeft, Folder, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Sheet, SheetButton } from '../../shared/Sheet';
import {
    closeNasFolderPicker,
    getNasFolderPickerOpen,
    subscribeNasFolderPicker,
} from '../../../services/nasFolderPicker';
import {
    listNasDirectories,
    type NasDirectoryErrorCode,
    type NasDirectoryListing,
} from '../../../services/nasLibrary';

// src/components/app/dialogs/NasFolderPickerDialog.tsx
// 面板模式（NAS）下的「音乐文件夹设置」：和飞牛音乐一样，直接在应用里点目录，
// 不用去系统设置里抄路径。选中的文件夹成为曲库根，后端据此重新扫描。
//
// 可浏览范围只有「可访问文件」里授权过的目录与应用数据目录，越界时后端返回 403，
// 这里换成「先去授权」的提示，而不是让人对着空列表发呆。

const ERROR_KEY: Record<NasDirectoryErrorCode, string> = {
    forbidden: 'localMusic.nasFolderForbidden',
    missing: 'localMusic.nasFolderMissing',
    failed: 'localMusic.nasFolderFailed',
};

const folderNameOf = (dirPath: string): string => {
    const segments = dirPath.split('/').filter(Boolean);
    return segments[segments.length - 1] || dirPath;
};

const NasFolderPickerDialog: React.FC = () => {
    const { t } = useTranslation();
    const isOpen = useSyncExternalStore(subscribeNasFolderPicker, getNasFolderPickerOpen);
    // null 表示还没进入任何目录（先列起始位置）；'' 表示起始位置本身是多根选择
    const [target, setTarget] = useState<string | null>(null);
    const [listing, setListing] = useState<NasDirectoryListing | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<NasDirectoryErrorCode | null>(null);
    // 同一个目录重新打开也要重新拉一次，所以另给一个序号
    const [reloadToken, setReloadToken] = useState(0);

    useEffect(() => {
        if (!isOpen) return;
        setTarget(null);
        setListing(null);
        setError(null);
        setReloadToken(token => token + 1);
        // 打开时先落到当前曲库根：和飞牛音乐的「音乐文件夹」一样先显示现在用的是哪个目录，
        // 再按需往上回退或往下一层。拿不到（首次加载/接口异常）就退回起始位置继续浏览。
        let cancelled = false;
        listNasDirectories()
            .then((next) => {
                // 只有一个授权目录时才自动落进去看内容；多个授权目录时停在起始视图，
                // 因为起始视图列出的就是全部已授权文件夹（它们已经合并成一个曲库了）。
                if (!cancelled && next.root && next.roots.length <= 1) setTarget(next.root);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [isOpen]);

    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        setLoading(true);
        setError(null);
        listNasDirectories(target ?? undefined)
            .then((next) => {
                if (!cancelled) setListing(next);
            })
            .catch((failure: unknown) => {
                if (cancelled) return;
                const code = (failure as { code?: NasDirectoryErrorCode } | null)?.code;
                setError(code && ERROR_KEY[code] ? code : 'failed');
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [isOpen, target, reloadToken]);

    const close = () => closeNasFolderPicker(null);
    const currentPath = listing?.path || '';
    // 平台一个文件夹都没授权：这不是权限错误，是还没配置，界面要给的是「去哪配」而不是「重试」
    const needsAuth = Boolean(listing?.needsAuth);
    // 已授权给音悦的全部文件夹：多个时会合并扫成一个曲库，这里只作为浏览入口
    const authRoots = listing?.roots ?? [];
    const parent = listing?.parent ?? null;

    return (
        <Sheet
            isOpen={isOpen}
            onClose={close}
            size="m"
            title={t('localMusic.nasFolderTitle')}
            subtitle={currentPath || t('localMusic.nasFolderSubtitle')}
            footer={(
                <>
                    <SheetButton onClick={close}>
                        {t('status.cancel')}
                    </SheetButton>
                    <SheetButton
                        variant="primary"
                        disabled={!currentPath}
                        onClick={() => closeNasFolderPicker(currentPath)}
                        title={currentPath
                            ? undefined
                            : needsAuth
                                ? t('localMusic.nasFolderNeedsAuth')
                                : t('localMusic.nasFolderMerged', { count: authRoots.length })}
                    >
                        {t('localMusic.nasFolderUse')}
                    </SheetButton>
                </>
            )}
        >
            <div className="flex h-[360px] flex-col">
                {authRoots.length > 1 && (
                    <div className="mb-2 shrink-0">
                        <div className="mb-1 text-[11px] text-zinc-500">{t('localMusic.nasFolderAuthored')}</div>
                        <div className="st-scroll flex gap-1.5 overflow-x-auto pb-1">
                            {authRoots.map(rootEntry => (
                                <button
                                    key={rootEntry.path}
                                    type="button"
                                    onClick={() => setTarget(rootEntry.path)}
                                    className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                                        currentPath === rootEntry.path
                                            ? 'border-white/25 bg-white/10 text-zinc-100'
                                            : 'border-white/10 text-zinc-400 hover:text-zinc-200'
                                    }`}
                                >
                                    {rootEntry.name}
                                </button>
                            ))}
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                            {t('localMusic.nasFolderMerged', { count: authRoots.length })}
                        </p>
                    </div>
                )}
                <div className="mb-2 flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setTarget(parent ?? null)}
                        disabled={!parent || loading}
                        className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-zinc-400 transition-colors hover:text-zinc-200 disabled:opacity-30"
                    >
                        <ChevronLeft size={14} />
                        {t('localMusic.nasFolderUp')}
                    </button>
                    {loading && <Loader2 size={13} className="animate-spin text-zinc-500" />}
                    <button
                        type="button"
                        onClick={() => setReloadToken(token => token + 1)}
                        disabled={loading}
                        className="ml-auto rounded-lg px-2 py-1 text-xs text-zinc-400 transition-colors hover:text-zinc-200 disabled:opacity-30"
                    >
                        {t('localMusic.nasFolderReload')}
                    </button>
                </div>

                {needsAuth ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center">
                        <Folder size={26} className="text-zinc-600" />
                        <p className="text-xs leading-relaxed text-zinc-300">{t('localMusic.nasFolderNeedsAuth')}</p>
                        <p className="text-[11px] leading-relaxed text-zinc-500">{t('localMusic.nasFolderNeedsAuthHint')}</p>
                        <SheetButton onClick={() => setReloadToken(token => token + 1)}>
                            {t('localMusic.nasFolderRecheck')}
                        </SheetButton>
                    </div>
                ) : error ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-zinc-400">
                        <span>{t(ERROR_KEY[error])}</span>
                        <SheetButton onClick={() => setReloadToken(token => token + 1)}>
                            {t('localMusic.nasFolderRetry')}
                        </SheetButton>
                    </div>
                ) : (
                    <div className="st-scroll flex-1 overflow-y-auto overscroll-contain rounded-xl border border-white/10">
                        {!loading && listing && listing.entries.length === 0 && (
                            <div className="flex h-full items-center justify-center px-6 text-center text-xs text-zinc-500">
                                {currentPath ? t('localMusic.nasFolderEmpty') : t('localMusic.nasFolderForbidden')}
                            </div>
                        )}
                        {listing?.entries.map((entry) => (
                            <button
                                key={entry.path}
                                type="button"
                                onClick={() => setTarget(entry.path)}
                                className="flex w-full items-center gap-3 border-b border-white/5 px-3 py-2.5 text-left text-sm transition-colors last:border-b-0 hover:bg-white/5"
                            >
                                <Folder size={16} className="shrink-0 text-zinc-400" />
                                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                                {entry.audioCount > 0 && (
                                    <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-zinc-300">
                                        {t('localMusic.nasSongCount', { count: entry.audioCount })}
                                    </span>
                                )}
                            </button>
                        ))}
                    </div>
                )}

                {currentPath && (
                    <div className="mt-2 truncate text-[11px] text-zinc-500" title={currentPath}>
                        {t('localMusic.nasFolderCurrent', { name: folderNameOf(currentPath) })}
                    </div>
                )}
            </div>
        </Sheet>
    );
};

export default React.memo(NasFolderPickerDialog);
