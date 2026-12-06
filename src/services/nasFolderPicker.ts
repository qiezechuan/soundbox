// src/services/nasFolderPicker.ts
// 「选择音乐目录」弹窗的请求桥。
//
// 内置曲库首页的导入动作活在 core 层（不认识 React），目录浏览器活在组件层，
// 这里用一个极小的外部 store 把「要开弹窗」这件事转成 Promise：
// 动作层 await 一个路径，弹窗拿到路径后 resolve 回去。同一时刻只允许一个弹窗。

type Resolver = (selectedPath: string | null) => void;

let pendingResolver: Resolver | null = null;
let isOpen = false;
const listeners = new Set<() => void>();

const emit = () => {
    listeners.forEach(listener => listener());
};

/** 打开目录浏览器，等用户选一个文件夹；取消或关闭时得到 null。 */
export const requestNasFolderPick = (): Promise<string | null> => {
    // 连点：先让上一次结束，避免那个 Promise 永远悬着
    if (pendingResolver) {
        const stale = pendingResolver;
        pendingResolver = null;
        stale(null);
    }
    return new Promise<string | null>((resolve) => {
        pendingResolver = resolve;
        isOpen = true;
        emit();
    });
};

export const subscribeNasFolderPicker = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

export const getNasFolderPickerOpen = (): boolean => isOpen;

/** 弹窗回填结果：传选中的绝对路径，或 null 表示取消。 */
export const closeNasFolderPicker = (selectedPath: string | null): void => {
    const resolve = pendingResolver;
    pendingResolver = null;
    isOpen = false;
    emit();
    resolve?.(selectedPath);
};
