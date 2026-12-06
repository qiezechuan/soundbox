import React from 'react';
import { ChevronRight, ExternalLink, Lightbulb, Sparkles, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { openPonderNavigation } from '../../../../services/ponder/pagePonderTarget';
import { getBuildKind } from '../../../../utils/buildProvenance';
import { PRIMARY_MODIFIER_LABEL } from '../../../../utils/platform';
import { HELP_TAB_PLAYER_CONTROLS, HELP_TAB_PRIMARY_SHORTCUTS } from '../../userGuideContent';
import { Button, CopyButton, Group, Keys, Link, Row, type SettingsGroupDef } from '../kit';
import { openOutsideLink } from '../../../../utils/system/outsideLink';
import { FoundUpdateRow } from './FoundUpdateRow';
import { ChinaDrivesRow } from './ChinaDrivesRow';

// src/components/modal/settings/pages/HelpPage.tsx
// The 帮助 page, reached from the foot of the side list: two entry cards (the release notes, the
// Ponder tutorials), the keyboard shortcuts and the player's keys side by side, and the version
// with a found update and the project link. A build that is not this repository's own says so under
// its version. It is not a settings category, so it
// is not in pages/index.ts and the search does not list it; the settings window mounts it itself
// and hands it the two dialogs it opens.

// 社区仓库（folia-ce/folia-web）：本站 folia-ce.cn 的部署来源；同步上游时别让链接被带回上游原版。
const REPOSITORY_URL = 'https://github.com/qiezechuan/soundbox';
const REPOSITORY_NAME = 'qiezechuan/soundbox';
// 「问题反馈」按钮跳这个仓库的 issue 页：版本行整行可复制，用户把它和复现步骤一起贴过去。
const ISSUES_URL = `${REPOSITORY_URL}/issues`;
// 界面与播放器来自上游 Folia Web（AGPL-3.0），帮助页留一个能看见上游的入口。
const UPSTREAM_URL = 'https://github.com/folia-ce/folia-web';
// 歌词数据来自这两个公开库，两个地址与设置里「歌词来源」页脚注的是同一对。
const AMLL_TTML_DB_URL = 'https://github.com/amll-dev/amll-ttml-db';
const LRCLIB_URL = 'https://lrclib.net';
const BUILD_KIND = getBuildKind();
// 版本行只报版本号。这个号和 FPK manifest 的 version 是同一个来源（package.json，见
// manifest/build-fpk.sh）：飞牛应用中心里看到的插件版本，和这里看到的必须是同一个数，
// 否则用户报问题时报的号对不上。commit 与分支不进这一行，诊断报告里另有。
const VERSION_INFO = `${__APP_VERSION_LABEL__} v${__APP_VERSION__}`
    + (__DOCKER_STACK_VERSION__ ? ` · Stack ${__DOCKER_STACK_VERSION__}` : '');

const SHORTCUTS: SettingsGroupDef = { id: 'helpShortcuts', titleKey: 'help.keyboardShortcuts' };
const PLAYER_KEYS: SettingsGroupDef = { id: 'helpPlayerControls', titleKey: 'help.playerControls' };
const ABOUT: SettingsGroupDef = { id: 'helpAbout', titleKey: 'help.version' };

/** Two columns that become one where a column would be narrower than 280px. */
const COLUMNS_CLASS = 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-x-3';

type TileProps = {
    testId: string;
    icon: LucideIcon;
    title: string;
    line: string;
    onClick: () => void;
};

/** An entry card: an icon, a title, one line, and an arrow. The whole card opens what it names. */
const Tile: React.FC<TileProps> = ({ testId, icon: Icon, title, line, onClick }) => (
    <button
        type="button"
        data-testid={testId}
        onClick={onClick}
        className="group st-t-fast flex min-h-[72px] items-center gap-3.5 rounded-xl bg-[var(--st-card)] px-4 py-3.5 text-left shadow-[0_0_0_1px_var(--st-line)] transition-colors hover:bg-[color-mix(in_srgb,var(--st-card)_93%,var(--st-t1))]"
    >
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-[var(--st-fill)] text-[color:var(--st-t1)]">
            <Icon size={18} />
        </span>
        <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold leading-5 text-[color:var(--st-t1)]">{title}</span>
            <span className="mt-0.5 block text-xs leading-[18px] text-[color:var(--st-t2)]">{line}</span>
        </span>
        <ChevronRight size={16} className="st-t-fast shrink-0 text-[color:var(--st-t3)] transition-transform group-hover:translate-x-0.5" />
    </button>
);

type KeyRowProps = {
    label: string;
    /** The keys are held with the primary modifier. */
    withPrimaryModifier?: boolean;
    /** One key, or two that do a pair of things: shown with a slash between them. */
    keys: ReadonlyArray<string>;
};

/** A compact row of a card: what a shortcut does, and its key caps. */
const KeyRow: React.FC<KeyRowProps> = ({ label, withPrimaryModifier, keys }) => (
    <div className="relative flex min-h-11 items-center justify-between gap-4 px-4 py-2 text-sm leading-5 text-[color:var(--st-t1)] before:absolute before:left-4 before:right-0 before:top-0 before:h-px before:bg-[var(--st-line)] first:before:hidden">
        <span className="min-w-0">{label}</span>
        <span className="inline-flex shrink-0 items-center gap-1">
            {keys.map((key, index) => (
                <React.Fragment key={key}>
                    {index > 0 && <span aria-hidden className="text-[11px] text-[color:var(--st-t3)]">/</span>}
                    <Keys keys={withPrimaryModifier && index === 0 ? [PRIMARY_MODIFIER_LABEL, key] : [key]} />
                </React.Fragment>
            ))}
        </span>
    </div>
);

type HelpPageProps = {
    onOpenReleaseNotes: () => void;
    /** Opens the 遇到问题？ dialog. */
    /** A click on the "Project:" label; the settings window counts them. */
    onProjectLabelClick: () => void;
    /** 打开 AI 帮助弹窗（上游恢复 AI 生成后的入口；弹窗本身可空实现）。 */
    onOpenAiHelp?: () => void;
};

const HelpPage: React.FC<HelpPageProps> = ({ onOpenReleaseNotes, onProjectLabelClick }) => {
    const { t } = useTranslation();

    return (
        <>
            <div className={`${COLUMNS_CLASS} mt-5 gap-y-3`}>
                <Tile
                    testId="help-release-notes"
                    icon={Sparkles}
                    title={t('help.releaseNotes')}
                    line={t('help.releaseNotesDescription')}
                    onClick={onOpenReleaseNotes}
                />
                <Tile
                    testId="help-page-ponder"
                    icon={Lightbulb}
                    title={t('help.ponder')}
                    line={t('help.ponderDescription')}
                    onClick={openPonderNavigation}
                />
            </div>

            {/* Each group is the first in a cell of its own, so the two headings stand level; the
                cells then sit as far under the cards above as any group does. */}
            <div className={`${COLUMNS_CLASS} mt-2 gap-y-2`}>
                <div>
                    <Group def={SHORTCUTS}>
                        {HELP_TAB_PRIMARY_SHORTCUTS.map(shortcut => (
                            <KeyRow key={shortcut.id} label={t(shortcut.titleKey, shortcut.fallback)} withPrimaryModifier keys={[shortcut.key]} />
                        ))}
                    </Group>
                </div>
                <div>
                    <Group def={PLAYER_KEYS}>
                        {HELP_TAB_PLAYER_CONTROLS.map(control => (
                            <KeyRow
                                key={control.id}
                                label={control.titleKeys.map(titleKey => t(titleKey)).join(' / ')}
                                withPrimaryModifier={control.withPrimaryModifier}
                                keys={control.keys}
                            />
                        ))}
                    </Group>
                </div>
            </div>

            <Group def={ABOUT} bare>
                <Row label={t('help.version')}>
                    {/* One piece of the row: a version too long for its line breaks inside itself and keeps the button beside it. */}
                    <span className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 select-text text-right font-mono text-xs text-[color:var(--st-t2)] [overflow-wrap:anywhere]">{VERSION_INFO}</span>
                        <CopyButton text={VERSION_INFO} />
                    </span>
                </Row>
                {/* 版本下面固定说一句「免费」：这一行是用户来找「我装的是什么」时一定会看到的地方。 */}
                <Row sub notice={t('help.freeNotice')} />
                {BUILD_KIND !== 'official' && (
                    <Row sub notice={t(BUILD_KIND === 'unofficial' ? 'options.unofficialBuildNotice' : 'options.selfHostedBuildNotice')} />
                )}
                <FoundUpdateRow sub />
                <ChinaDrivesRow sub quiet />
                <Row
                    label={(
                        // The settings window counts the clicks and shows the cat at the seventh.
                        <button type="button" onClick={onProjectLabelClick} className="cursor-default">{t('help.madeBy')}</button>
                    )}
                >
                    {/*
                     * 这颗就是「跳仓库」的那颗按钮 —— 以前用的是 quiet 那一档（24px 高、次级
                     * 文字色、没有底），手机上再乘一遍界面缩放就只剩指甲盖那么一点，而它的行
                     * 标题写的是「项目：」—— 一行没有任何链接暗示的字里藏着一粒灰字，看上去
                     * 就跟「仓库链接被删了」一模一样。
                     *
                     * 所以改成常规那一档（Button 缺省即 fill）：有底色和自身高度，看得出来能
                     * 按；外链图标保留。行标题（含那个数到第七下出猫的点击）一个字都不动。
                     */}
                    <Button onClick={() => openOutsideLink(REPOSITORY_URL)}>
                        {REPOSITORY_NAME}
                        <ExternalLink size={12} />
                    </Button>
                </Row>
                {/*
                 * 「问题反馈」：项目行的下一行。版本行可以整行复制，这一行的副行直接点名
                 * 「附上插件版本和复现步骤」，用户点进去贴的就是这两个。
                 */}
                <Row label={t('help.issueFeedback')}>
                    <Button onClick={() => openOutsideLink(ISSUES_URL)}>
                        GitHub Issues
                        <ExternalLink size={12} />
                    </Button>
                </Row>
                <Row sub notice={t('help.issueFeedbackNotice')} />
                {/* 上游项目：界面与播放器来自 Folia Web，协议 AGPL-3.0，留一颗「查看上游」。 */}
                <Row label={t('help.openSourceProject')}>
                    <Button onClick={() => openOutsideLink(UPSTREAM_URL)}>
                        {t('help.viewUpstream')}
                        <ExternalLink size={12} />
                    </Button>
                </Row>
                <Row sub notice={t('help.upstreamNotice')} />
                {/* 歌词数据的署名：两行 —— 去哪看（两个仓库），和它们各自的协议、以及歌词版权归谁。 */}
                <Row label={t('help.lyricDataSources')}>
                    <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-xs leading-[18px] text-[color:var(--st-t1)]">
                        <Link href={AMLL_TTML_DB_URL}>AMLL TTML DB</Link>
                        <Link href={LRCLIB_URL}>LRCLIB</Link>
                    </span>
                </Row>
                <Row sub notice={t('help.lyricDataCreditNotice')} />
            </Group>
        </>
    );
};

export default HelpPage;


