// 后端曲库扫描进度（NAS 模式专属）。
//
// 扫描在服务端跑，前端只能靠轮询 /library 拿到「扫到第几首」，所以这里做一个极简的外部 store：
// 轮询结果写进来，进度条组件用 useSyncExternalStore 读。放在 services 里而不是某个 UI 主题里，
// 是因为 grid / bravais / tui 三套界面都要能看到同一个进度。

export type NasScanPhase = 'walk' | 'parse' | 'idle';

export interface NasScanProgress {
    /** 后端是否正在扫描；false 时进度条不该显示。 */
    active: boolean;
    /** walk = 还在数目录找文件（总数未知）；parse = 正在解析 x/total。 */
    phase: NasScanPhase;
    total: number;
    done: number;
    /** 命中缓存、直接复用上一轮结论（含「没有歌词」判定）的歌曲数。 */
    cached: number;
    failed: number;
    startedAt: number;
    elapsedMs: number;
    /** 正在扫的曲库根名字（进度文案里显示）。 */
    rootName: string;
}

const IDLE: NasScanProgress = {
    active: false,
    phase: 'idle',
    total: 0,
    done: 0,
    cached: 0,
    failed: 0,
    startedAt: 0,
    elapsedMs: 0,
    rootName: '',
};

let state: NasScanProgress = IDLE;
const listeners = new Set<() => void>();

export const getNasScanProgress = (): NasScanProgress => state;

export const subscribeNasScanProgress = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

/** 后端返回的 progress 字段 → store。字段缺失时按 idle 处理，不让界面卡在上一次的进度上。 */
export const updateNasScanProgress = (next: Partial<NasScanProgress> & { active: boolean }): void => {
    const merged: NasScanProgress = {
        active: next.active,
        phase: next.phase ?? (next.active ? 'walk' : 'idle'),
        total: Math.max(0, next.total ?? 0),
        done: Math.max(0, next.done ?? 0),
        cached: Math.max(0, next.cached ?? 0),
        failed: Math.max(0, next.failed ?? 0),
        startedAt: next.startedAt ?? 0,
        elapsedMs: Math.max(0, next.elapsedMs ?? 0),
        // 根名不是每轮轮询都变：没给就沿用上一次，免得文案抖成空
        rootName: next.rootName ?? (next.active ? state.rootName : ''),
    };
    if (
        merged.active === state.active
        && merged.phase === state.phase
        && merged.total === state.total
        && merged.done === state.done
        && merged.cached === state.cached
        && merged.failed === state.failed
        && merged.startedAt === state.startedAt
    ) {
        return;
    }
    state = merged;
    listeners.forEach(listener => listener());
};
