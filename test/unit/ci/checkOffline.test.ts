// test/unit/ci/checkOffline.test.ts
// ci/checkOffline.ts 的自测：命中判定、放行名单匹配、以及仓库当前状态必须干净。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
    FORBIDDEN_HOSTS,
    loadAllowlist,
    repoRoot,
    scanDirs,
    scanFile,
} from '../../../ci/checkOffline';

const tempDirs: string[] = [];

const makeTree = (files: Record<string, string>): string => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-gate-'));
    tempDirs.push(root);
    for (const [name, content] of Object.entries(files)) {
        const full = path.join(root, name);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf8');
    }
    return root;
};

afterEach(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('scanFile', () => {
    it('认出在线平台主机名及其子域', () => {
        const root = makeTree({
            'a.ts': [
                'const qq = "https://u.y.qq.com/cgi-bin";',
                'const kg = "complexsearch.kugou.com";',
                'const netease = "https://music.163.com/api";',
            ].join('\n'),
        });
        const findings = scanFile(path.join(root, 'a.ts'), 'a.ts');
        expect(findings.map(finding => finding.hit).sort()).toEqual([
            'complexsearch.kugou.com',
            'music.163.com',
            'u.y.qq.com',
        ]);
        expect(findings.every(finding => finding.file === 'a.ts')).toBe(true);
        expect(findings.find(finding => finding.hit === 'complexsearch.kugou.com')?.line).toBe(2);
    });

    it('不把左侧相邻的不是主机名字符当成主机名的一部分', () => {
        const root = makeTree({ 'b.ts': 'const x = "myqq.com.evil-ish";\nconst y = "https://qq.com/a";' });
        const findings = scanFile(path.join(root, 'b.ts'), 'b.ts');
        // 只该命中真正的 qq.com；myqq.com 这类不是被禁主机。
        expect(findings.map(finding => finding.hit)).toEqual(['qq.com']);
    });

    it('纯本地内容不产生命中', () => {
        const root = makeTree({ 'c.ts': 'const navidrome = "http://192.168.1.10:4533";\nconst mb = "musicbrainz.org";' });
        expect(scanFile(path.join(root, 'c.ts'), 'c.ts')).toEqual([]);
    });
});

describe('scanDirs', () => {
    it('放行名单按文件与原文精确匹配，未覆盖的仍算违规', () => {
        const root = makeTree({
            'src/ok.ts': 'const ns = "http://music.apple.com/lyric-ttml-internal";',
            'src/bad.ts': 'const url = "https://music.apple.com/api";',
            'src/skip.png': 'kugou.com',
        });
        const { findings, allowed } = scanDirs(['src'], root, [
            { file: 'src/ok.ts', match: 'music.apple.com', reason: 'TTML 命名空间' },
        ]);
        expect(allowed.map(entry => entry.file)).toEqual(['src/ok.ts']);
        expect(findings.map(finding => finding.file)).toEqual(['src/bad.ts']);
    });
});

describe('仓库现状', () => {
    it('源码里没有在线音乐平台主机名（除放行项）', () => {
        const { findings } = scanDirs(['src', 'electron', 'shared'], repoRoot);
        expect(findings.map(finding => `${finding.file}:${finding.line} ${finding.hit}`)).toEqual([]);
    });

    it('放行名单每条都写了理由', () => {
        for (const entry of loadAllowlist()) expect(entry.reason.trim().length).toBeGreaterThan(0);
    });

    it('禁用的品牌列表非空（防止规则表被误删空）', () => {
        expect(FORBIDDEN_HOSTS.length).toBeGreaterThan(10);
    });
});
